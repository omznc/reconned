// Imports researched airsoft clubs and events (research/gemini-clubs-events.json).
//
//   DATABASE_URL=postgresql://... bun run scripts/import-research.ts --file <json>            # dry run (default)
//   DATABASE_URL=postgresql://... bun run scripts/import-research.ts --file <json> --apply
//
// There is no service layer to call. The admin route creates clubs inline, and POST /events needs
// an active club manager, which an unclaimed club has none of. So this script mirrors the inserts of
// `routes/admin/unclaimed-clubs.ts` and `routes/events.ts`, in one transaction. It imports only the
// schema and the URL rules, never `lib/env`, so it needs DATABASE_URL and nothing else.
// It does not touch Redis: purge the route cache after --apply (see the notes in the PR).
//
// Safe to re-run: a record that exists (same name, website or Instagram handle; same club and date
// or name for an event) is skipped, and a field that has a value is never overwritten.
import { randomUUIDv7 } from "bun";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { city, club, clubAuditLog, clubMembership, country, event } from "../src/drizzle/schema";
import { isHttpsUrl, normalizeWebsiteUrl } from "../src/lib/validation-contracts";

type Source = { url: string; seenOn?: string };
type NewClub = {
	name: string;
	altNames?: string[];
	country: string;
	city: string | null;
	locationText: string | null;
	latitude: number | null;
	longitude: number | null;
	website: string | null;
	instagram: string | null;
	facebook: string | null;
	contactEmail: string | null;
	contactPhone: string | null;
	foundedYear: number | null;
	description: string | null;
	active: boolean;
	confidence: string;
	sources: Source[];
};
type ClubUpdate = { name: string; change: string; details: string; sources: Source[] };
type ResearchEvent = {
	name: string;
	city: string | null;
	organizerClub: string | null;
	status: string;
	dateStart: string | null;
	dateEnd: string | null;
	registrationOpens: string | null;
	registrationCloses: string | null;
	costPerPerson: number | null;
	currency: string | null;
	country: string | null;
	locationText: string | null;
	googleMapsLink: string | null;
	maxAttendees: number | null;
	description: string | null;
	gearRules: string | null;
	registrationUrl: string | null;
	includes: Record<string, boolean | null> | null;
	sources: Source[];
};

const SOURCE_TAG = "research-import-2026-12-13";
const FALLBACK_CLUB = "RECONNED";
const MIN_EVENT_START = Date.parse("2026-12-14T00:00:00Z");
const EUR_TO_BAM = 1.95583; // fixed peg; the app shows every event price as KM
const TIMEZONE: Record<string, string> = { Greece: "Europe/Athens", Bulgaria: "Europe/Sofia" };
const DEFAULT_TIMEZONE = "Europe/Sarajevo";
const GENERIC_WORDS = new Set([
	"airsoft",
	"klub",
	"club",
	"udruga",
	"drustvo",
	"team",
	"tim",
	"ask",
	"at",
	"au",
	"srk",
	"the",
]);

// ---------- text helpers ----------

const fold = (value: string) =>
	value
		.replace(/đ/g, "d")
		.replace(/Đ/g, "D")
		.normalize("NFD")
		.replace(/\p{Diacritic}/gu, "")
		.toLowerCase();

/** Case and diacritics insensitive name key. */
const nameKey = (value: string) =>
	fold(value)
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
/** Looser key for the "possible duplicate" warning only. */
const looseKey = (value: string) =>
	nameKey(value)
		.split(" ")
		.filter((word) => word && !GENERIC_WORDS.has(word))
		.join(" ");
const cityKey = (value: string) =>
	fold(value.replace(/^(grad|opcina|opstina|city of)\s+/i, "")).replace(/[^a-z0-9]+/g, "");

/** Host and path of a URL, without scheme, "www." and a trailing slash. `?id=` stays (Facebook profiles). */
function urlKey(value: string | null | undefined): string | null {
	if (!value) return null;
	try {
		const url = new URL(value.includes("://") ? value : `https://${value}`);
		const id = url.searchParams.get("id");
		return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${id ? `?id=${id}` : ""}`.toLowerCase();
	} catch {
		return null;
	}
}

function instagramHandle(value: string | null | undefined): string | null {
	if (!value) return null;
	const match =
		value.match(/instagram\.com\/([A-Za-z0-9._]+)/i) ??
		(/^@?[A-Za-z0-9._]+$/.test(value) ? [null, value.replace("@", "")] : null);
	const handle = match?.[1]?.toLowerCase();
	return handle && !["p", "reel", "explore", "accounts"].includes(handle) && handle.length <= 30 ? handle : null;
}

/** The app accepts https URLs only (`httpsUrl`). Returns null, with the reason, for anything else. */
function acceptWebsite(value: string | null | undefined): { url: string | null; rejected?: string } {
	if (!value) return { url: null };
	const normalized = normalizeWebsiteUrl(value);
	return isHttpsUrl(normalized) ? { url: normalized } : { url: null, rejected: value };
}

// ---------- date helpers ----------

/** UTC instant of a wall-clock time in an IANA zone. */
function zoned(date: string, time: string, timeZone: string): Date {
	const guess = new Date(`${date}T${time}:00Z`);
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		})
			.formatToParts(guess)
			.map((part) => [part.type, part.value]),
	);
	const asUtc = Date.parse(
		`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`,
	);
	return new Date(guess.getTime() - (asUtc - guess.getTime()));
}

const isDateOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Date-only values get a default local time. Values with a time and an offset parse as they are. */
function instant(value: string, defaultTime: string, timeZone: string): Date {
	return isDateOnly(value) ? zoned(value, defaultTime, timeZone) : new Date(value);
}

// ---------- context ----------

type Db = ReturnType<typeof drizzle>;
type ClubRow = typeof club.$inferSelect;
type CityRow = { id: number; name: string; slug: string; latitude: string | null; longitude: string | null };
type CityColumns = {
	cityId: number | null;
	city: string | null;
	citySlug: string | null;
	cityLat: number | null;
	cityLng: number | null;
};

type PlanClub = { id: string; row: typeof club.$inferInsert; sources: Source[]; confidence: string; active: boolean };
type PlanUpdate = { id: string; name: string; set: Record<string, string>; sources: Source[] };
type PlanEvent = { id: string; clubId: string; clubName: string; fallback: boolean; row: typeof event.$inferInsert };
type Plan = {
	clubs: PlanClub[];
	deduped: string[];
	warnings: string[];
	updates: Map<string, PlanUpdate>;
	claimedSkipped: string[];
	updateNotes: string[];
	events: PlanEvent[];
	eventSkips: string[];
};

type Ctx = {
	db: Db;
	countryByName: Map<string, number>;
	existingClubs: ClubRow[];
	clubByName: Map<string, ClubRow>;
	/** Club name key -> club id, for existing and planned clubs. */
	clubIdByName: Map<string, string>;
	claimed: Set<string>;
	seenEvents: Array<{ clubId: string; name: string; day: string }>;
	takenWebsites: Map<string, string>;
	takenHandles: Map<string, string>;
	looseNames: Map<string, string>;
	cityCache: Map<number, Map<string, CityRow[]>>;
};

async function loadContext(db: Db): Promise<Ctx> {
	const [countries, existingClubs, memberRows, existingEvents] = await Promise.all([
		db.select({ id: country.id, name: country.name }).from(country),
		db.select().from(club),
		db
			.select({ clubId: clubMembership.clubId })
			.from(clubMembership)
			.where(eq(clubMembership.status, "ACTIVE"))
			.groupBy(clubMembership.clubId),
		db.select({ clubId: event.clubId, name: event.name, dateStart: event.dateStart }).from(event),
	]);
	const ctx: Ctx = {
		db,
		countryByName: new Map(countries.map((row) => [nameKey(row.name), row.id])),
		existingClubs,
		clubByName: new Map(existingClubs.map((row) => [nameKey(row.name), row])),
		clubIdByName: new Map(existingClubs.map((row) => [nameKey(row.name), row.id])),
		// Unclaimed means no ACTIVE membership of any role (the admin list checks the owner only).
		claimed: new Set(memberRows.map((row) => row.clubId)),
		seenEvents: existingEvents.map((row) => ({
			clubId: row.clubId,
			name: nameKey(row.name),
			day: row.dateStart.slice(0, 10),
		})),
		takenWebsites: new Map(),
		takenHandles: new Map(),
		looseNames: new Map(),
		cityCache: new Map(),
	};
	for (const row of existingClubs) registerClub(ctx, row.id, row.name, row.website, row.instagramUsername);
	return ctx;
}

function registerClub(ctx: Ctx, id: string, name: string, website: string | null, handle: string | null) {
	const siteKey = urlKey(website);
	if (siteKey) ctx.takenWebsites.set(siteKey, id);
	for (const found of [handle, instagramHandle(website)]) if (found) ctx.takenHandles.set(found, id);
	ctx.looseNames.set(looseKey(name), name);
}

async function citiesOf(ctx: Ctx, countryId: number): Promise<Map<string, CityRow[]>> {
	const cached = ctx.cityCache.get(countryId);
	if (cached) return cached;
	const rows = await ctx.db
		.select({ id: city.id, name: city.name, slug: city.slug, latitude: city.latitude, longitude: city.longitude })
		.from(city)
		.where(and(eq(city.countryId, countryId), eq(city.enabled, true)));
	const index = new Map<string, CityRow[]>();
	for (const row of rows) index.set(cityKey(row.name), [...(index.get(cityKey(row.name)) ?? []), row]);
	ctx.cityCache.set(countryId, index);
	return index;
}

// ---------- 1. new clubs ----------

/** A single City row for the name, as `resolveClubCity` would store it. Ambiguous or unknown names stay as location text. */
async function resolveCity(
	ctx: Ctx,
	item: NewClub,
	countryId: number | null,
	warnings: string[],
): Promise<CityColumns> {
	const none = { cityId: null, city: null, citySlug: null, cityLat: null, cityLng: null };
	if (!item.city || countryId === null) return none;
	const found = (await citiesOf(ctx, countryId)).get(cityKey(item.city)) ?? [];
	const [only] = found;
	if (found.length === 1 && only)
		return {
			cityId: only.id,
			city: only.name,
			citySlug: only.slug,
			cityLat: only.latitude === null ? null : Number(only.latitude),
			cityLng: only.longitude === null ? null : Number(only.longitude),
		};
	warnings.push(
		`${item.name}: city "${item.city}" ${found.length ? "is ambiguous" : "not in City table"}, kept as location text`,
	);
	return none;
}

function findExistingClub(ctx: Ctx, plan: Plan, key: string, website: string | null, handle: string | null) {
	const byId = (id: string | undefined) =>
		id === undefined
			? undefined
			: (ctx.existingClubs.find((row) => row.id === id) ?? plan.clubs.find((row) => row.id === id)?.row);
	return (
		ctx.clubByName.get(key) ??
		byId(ctx.takenWebsites.get(urlKey(website) ?? "")) ??
		byId(ctx.takenHandles.get(handle ?? "")) ??
		plan.clubs.find((row) => nameKey(row.row.name) === key)?.row
	);
}

function warnLooseDuplicates(ctx: Ctx, item: NewClub, warnings: string[]) {
	for (const alias of [item.name, ...(item.altNames ?? [])]) {
		const loose = ctx.looseNames.get(looseKey(alias));
		if (loose && looseKey(alias))
			warnings.push(`${item.name}: "${alias}" looks like "${loose}" (created anyway, check by hand)`);
	}
	for (const alias of item.altNames ?? []) ctx.looseNames.set(looseKey(alias), item.name);
}

async function planNewClub(ctx: Ctx, plan: Plan, item: NewClub) {
	const key = nameKey(item.name);
	const site = acceptWebsite(item.website);
	const facebook = acceptWebsite(item.facebook);
	const handle = instagramHandle(item.instagram);
	const website = site.url ?? facebook.url; // the app keeps a Facebook page in `website` when there is no site
	if (site.rejected) plan.warnings.push(`${item.name}: website ${site.rejected} is not https, left out`);
	if (facebook.rejected) plan.warnings.push(`${item.name}: facebook ${facebook.rejected} is not https, left out`);

	const hit = findExistingClub(ctx, plan, key, website, handle);
	if (hit) {
		plan.deduped.push(`${item.name} -> existing "${hit.name}"`);
		ctx.clubIdByName.set(key, hit.id);
		return;
	}
	warnLooseDuplicates(ctx, item, plan.warnings);

	const countryId = ctx.countryByName.get(nameKey(item.country)) ?? null;
	if (countryId === null) plan.warnings.push(`${item.name}: country "${item.country}" not in Country table`);
	const cityColumns = await resolveCity(ctx, item, countryId, plan.warnings);
	const row = clubRow(item, { countryId, website, handle, ...cityColumns });
	plan.clubs.push({
		id: row.id as string,
		row,
		sources: item.sources,
		confidence: item.confidence,
		active: item.active,
	});
	ctx.clubIdByName.set(key, row.id as string);
	registerClub(ctx, row.id as string, item.name, website, handle);
}

/**
 * A random time 2 hours to 20 days before now. The home feed sorts by createdAt, so one shared import
 * time would show every imported row as posted in the same minute.
 */
function spreadStamp(now: Date = new Date()): string {
	return new Date(now.getTime() - 2 * 3_600_000 - Math.random() * 20 * 86_400_000).toISOString();
}

/** The columns the admin create route writes. */
function clubRow(
	item: NewClub,
	resolved: CityColumns & { countryId: number | null; website: string | null; handle: string | null },
): typeof club.$inferInsert {
	const now = spreadStamp();
	return {
		id: randomUUIDv7(),
		name: item.name,
		countryId: resolved.countryId,
		location: item.locationText || item.city || null,
		cityId: resolved.cityId,
		city: resolved.city,
		citySlug: resolved.citySlug,
		// The map shows only clubs with coordinates. With none researched, use the city centre with up to
		// about 1 km of offset, so that clubs in one city do not cover each other.
		latitude:
			item.latitude ?? (resolved.cityLat === null ? null : resolved.cityLat + (Math.random() - 0.5) * 0.018),
		longitude:
			item.longitude ?? (resolved.cityLng === null ? null : resolved.cityLng + (Math.random() - 0.5) * 0.025),
		description: item.description || null,
		slug: null, // the app has no server-side slug generator; owners pick a slug, URLs work by id
		dateFounded: item.foundedYear ? `${item.foundedYear}-01-01T00:00:00.000Z` : null,
		contactPhone: item.contactPhone || null,
		contactEmail: item.contactEmail || null,
		website: resolved.website,
		instagramUsername: resolved.handle,
		createdAt: now,
		updatedAt: now,
	};
}

// ---------- 2. existing club updates ----------

/** Puts one link into the first empty field. Never overwrites. */
function addLink(row: ClubRow, update: PlanUpdate, url: string, notes: string[]) {
	if (/instagram\.com/i.test(url) && instagramHandle(url)) {
		if (row.instagramUsername || update.set.instagramUsername)
			notes.push(`${row.name}: instagramUsername already set, kept`);
		else update.set.instagramUsername = instagramHandle(url) as string;
		return;
	}
	const checked = acceptWebsite(url);
	if (!checked.url) notes.push(`${row.name}: ${url} is not https, not added`);
	else if (row.website || update.set.website) notes.push(`${row.name}: website already set, link not added`);
	else update.set.website = checked.url;
}

function planClubUpdate(ctx: Ctx, plan: Plan, item: ClubUpdate) {
	if (item.change !== "new link") return; // "new event" rows are covered by the events list
	const row = ctx.clubByName.get(nameKey(item.name));
	if (!row) {
		plan.updateNotes.push(`${item.name}: no club with this exact name`);
		return;
	}
	if (ctx.claimed.has(row.id)) {
		if (!plan.claimedSkipped.includes(row.name)) plan.claimedSkipped.push(row.name);
		return;
	}
	const url = item.details.match(/https?:\/\/[^\s'"]+/)?.[0]?.replace(/[.,;)]+$/, "");
	if (!url) {
		plan.updateNotes.push(`${item.name}: no URL in details`);
		return;
	}
	const update = plan.updates.get(row.id) ?? { id: row.id, name: row.name, set: {}, sources: [] };
	addLink(row, update, url, plan.updateNotes);
	update.sources.push(...item.sources);
	if (Object.keys(update.set).length) plan.updates.set(row.id, update);
}

// ---------- 3. events ----------

type EventWindow = { start: Date; end: Date; open: Date; close: Date };

/**
 * Registration on RECONNED is closed at import (see below). A date-only start is 09:00 local, a date-only end is 18:00 local, and an end
 * that is not after the start becomes start + 4 h. The route needs open < close <= end.
 */
function eventWindow(item: ResearchEvent, now: Date): EventWindow | string {
	const timeZone = (item.country && TIMEZONE[item.country]) || DEFAULT_TIMEZONE;
	const start = instant(item.dateStart as string, "09:00", timeZone);
	if (Number.isNaN(start.getTime())) return `dateStart "${item.dateStart}" is not a date`;
	if (start.getTime() < MIN_EVENT_START) return `starts ${item.dateStart}, before 2026-12-14`;
	let end = item.dateEnd ? instant(item.dateEnd, "18:00", timeZone) : new Date(Number.NaN);
	if (!(end.getTime() > start.getTime())) end = new Date(start.getTime() + 4 * 3_600_000);
	// An unclaimed club has no manager to approve registrations, so the window is closed at import.
	// People register through the organizer's link in the description; a club that claims the event can reopen it.
	return { start, end, open: new Date(now.getTime() - 60_000), close: now };
}

function eventDescription(item: ResearchEvent): { description: string; cost: number } {
	const extra: string[] = [];
	let cost = 0;
	if (item.costPerPerson && item.currency === "EUR") cost = Math.round(item.costPerPerson * EUR_TO_BAM * 100) / 100;
	else if (item.costPerPerson) extra.push(`Price: ${item.costPerPerson} ${item.currency ?? ""}`.trim());
	if (item.gearRules) extra.push(item.gearRules);
	if (item.registrationUrl) extra.push(`Info: ${item.registrationUrl}`);
	return {
		description: [item.description || `${item.name}. Details to be confirmed by the organizer.`, ...extra].join(
			"\n\n",
		),
		cost,
	};
}

function planEvent(ctx: Ctx, plan: Plan, item: ResearchEvent, fallbackId: string, now: Date) {
	if (!item.dateStart) {
		plan.eventSkips.push(`${item.name} (${item.organizerClub ?? "no organizer"}): no dateStart`);
		return;
	}
	const window = eventWindow(item, now);
	if (typeof window === "string") {
		plan.eventSkips.push(`${item.name} (${item.organizerClub ?? "no organizer"}): ${window}`);
		return;
	}
	const organizerId = item.organizerClub ? ctx.clubIdByName.get(nameKey(item.organizerClub)) : undefined;
	const clubId = organizerId ?? fallbackId;
	const clubName = organizerId ? (item.organizerClub as string) : FALLBACK_CLUB;
	const day = window.start.toISOString().slice(0, 10);
	const duplicate = ctx.seenEvents.find(
		(row) =>
			row.clubId === clubId &&
			(row.name === nameKey(item.name) || Math.abs(Date.parse(row.day) - Date.parse(day)) <= 86_400_000),
	);
	if (duplicate) {
		plan.eventSkips.push(`${item.name} (${clubName}): already exists on ${duplicate.day}`);
		return;
	}
	ctx.seenEvents.push({ clubId, name: nameKey(item.name), day });

	const row = eventRow(item, clubId, window, now);
	plan.events.push({ id: row.id as string, clubId, clubName, fallback: !organizerId, row });
}

/** The columns the POST /events route writes. */
function eventRow(item: ResearchEvent, clubId: string, window: EventWindow, now: Date): typeof event.$inferInsert {
	const { description, cost } = eventDescription(item);
	const stamp = spreadStamp(now);
	const has = (meal: string) => item.includes?.[meal] === true;
	return {
		id: randomUUIDv7(),
		clubId,
		name: item.name.slice(0, 100),
		description,
		costPerPerson: cost,
		location: (item.locationText || item.city || item.country || "TBA").slice(0, 100),
		googleMapsLink: item.googleMapsLink || null,
		dateStart: window.start.toISOString(),
		dateEnd: window.end.toISOString(),
		dateRegistrationsOpen: window.open.toISOString(),
		dateRegistrationsClose: window.close.toISOString(),
		slug: null,
		isPrivate: false,
		maxAttendees: item.maxAttendees ?? null,
		hasBreakfast: has("breakfast"),
		hasLunch: has("lunch"),
		hasDinner: has("dinner"),
		hasSnacks: has("snacks"),
		hasDrinks: has("drinks"),
		hasPrizes: has("prizes"),
		createdAt: stamp,
		updatedAt: stamp,
	};
}

// ---------- report ----------

function printReport(ctx: Ctx, plan: Plan, total: number, header: string) {
	const lines = [header, `\nCLUBS TO CREATE (${plan.clubs.length} of ${total})`];
	for (const item of plan.clubs) {
		const r = item.row;
		lines.push(
			`  + ${r.name} | ${r.city ?? `(no city: ${r.location})`} | ${r.website ?? "-"} | ig:${r.instagramUsername ?? "-"} | ${item.confidence}${item.active ? "" : " | inactive"}`,
		);
	}
	lines.push(`\nDEDUPED, NOT CREATED (${plan.deduped.length})`, ...plan.deduped.map((line) => `  = ${line}`));
	lines.push(`\nEXISTING CLUBS TO UPDATE (${plan.updates.size})`);
	for (const item of plan.updates.values()) lines.push(`  ~ ${item.name}: ${JSON.stringify(item.set)}`);
	lines.push(`\nCLAIMED CLUBS SKIPPED (${plan.claimedSkipped.length}): ${plan.claimedSkipped.join(", ") || "none"}`);
	lines.push(`\nUPDATE NOTES (${plan.updateNotes.length})`, ...plan.updateNotes.map((line) => `  - ${line}`));
	lines.push(`\nEVENTS TO CREATE (${plan.events.length})`);
	for (const item of plan.events) {
		const tags = `${item.fallback ? " (FALLBACK)" : ""}${ctx.claimed.has(item.clubId) ? " (claimed club)" : ""}`;
		lines.push(
			`  + ${item.row.name} | ${item.clubName}${tags} | ${item.row.dateStart} -> ${item.row.dateEnd} | reg ${item.row.dateRegistrationsOpen} -> ${item.row.dateRegistrationsClose}`,
		);
	}
	lines.push(`\nEVENTS SKIPPED (${plan.eventSkips.length})`, ...plan.eventSkips.map((line) => `  - ${line}`));
	lines.push(`\nWARNINGS (${plan.warnings.length})`, ...plan.warnings.map((line) => `  ! ${line}`));
	console.log(lines.join("\n"));
}

// ---------- apply ----------

/** One transaction: a failure writes nothing. Mirrors the audit rows of the admin club and event routes. */
async function applyPlan(db: Db, plan: Plan) {
	await db.transaction(async (tx) => {
		const audit = (clubId: string, actionType: string, actionData: Record<string, unknown>) =>
			tx.insert(clubAuditLog).values({
				id: randomUUIDv7(),
				clubId,
				actionType,
				actionData,
				userId: null,
				createdAt: new Date().toISOString(),
			});
		for (const item of plan.clubs) {
			await tx.insert(club).values(item.row);
			await audit(item.id, "CLUB_CREATE", {
				name: item.row.name,
				location: item.row.location,
				slug: null,
				createdByAdmin: true,
				unclaimed: true,
				importedFrom: SOURCE_TAG,
				confidence: item.confidence,
				active: item.active,
				sources: item.sources,
			});
		}
		for (const item of plan.updates.values()) {
			await tx
				.update(club)
				.set({ ...item.set, updatedAt: new Date().toISOString() })
				.where(eq(club.id, item.id));
			await audit(item.id, "CLUB_UPDATE", {
				updatedByAdmin: true,
				unclaimed: true,
				importedFrom: SOURCE_TAG,
				fields: Object.keys(item.set),
				sources: item.sources,
			});
		}
		for (const item of plan.events) {
			await tx.insert(event).values(item.row);
			await audit(item.clubId, "EVENT_CREATE", {
				id: item.id,
				name: item.row.name,
				description: item.row.description,
				costPerPerson: item.row.costPerPerson,
				location: item.row.location,
				dateStart: item.row.dateStart,
				dateEnd: item.row.dateEnd,
				importedFrom: SOURCE_TAG,
			});
		}
	});
}

async function main() {
	const args = process.argv.slice(2);
	const apply = args.includes("--apply");
	const fileFlag = args.indexOf("--file");
	const file = fileFlag >= 0 ? args[fileFlag + 1] : `${import.meta.dir}/../../../research/gemini-clubs-events.json`;
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl || !file) throw new Error("Set DATABASE_URL and pass --file <path>");

	// Research data is untrusted: JSON.parse only. Every value goes into a typed, parameterised insert.
	const data = JSON.parse(await Bun.file(file).text()) as {
		newClubs: NewClub[];
		existingClubUpdates: ClubUpdate[];
		events: ResearchEvent[];
	};

	const db = drizzle({ connection: { url: databaseUrl, max: 1, connectionTimeout: 10 } });
	if (!apply) await db.execute(sql`SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`);

	const ctx = await loadContext(db);
	const fallbackId = ctx.clubIdByName.get(nameKey(FALLBACK_CLUB));
	if (!fallbackId) throw new Error(`Fallback club "${FALLBACK_CLUB}" not found`);
	const plan: Plan = {
		clubs: [],
		deduped: [],
		warnings: [],
		updates: new Map(),
		claimedSkipped: [],
		updateNotes: [],
		events: [],
		eventSkips: [],
	};
	for (const item of data.newClubs) await planNewClub(ctx, plan, item);
	for (const item of data.existingClubUpdates) planClubUpdate(ctx, plan, item);
	const now = new Date();
	for (const item of data.events) planEvent(ctx, plan, item, fallbackId, now);

	printReport(ctx, plan, data.newClubs.length, `Mode: ${apply ? "APPLY" : "DRY RUN"}   file: ${file}`);
	if (!apply) {
		console.log("\nDry run: nothing written. Pass --apply to write.");
	} else {
		await applyPlan(db, plan);
		console.log(
			`\nApplied: ${plan.clubs.length} clubs, ${plan.updates.size} updates, ${plan.events.length} events.`,
		);
	}
	process.exit(0);
}

await main();
