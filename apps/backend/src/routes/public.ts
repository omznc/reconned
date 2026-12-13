import { Router } from "@reconned/router";
import { and, count, eq, exists, ilike, or, type SQL, sql } from "drizzle-orm";
import * as z from "zod";
import { city, club, clubAlliance, clubMembership, country, event, featureFlag, user } from "../drizzle/schema";
import { db } from "../lib/db";
import { isFeatureEnabled } from "../lib/feature-flags";
import { FEED_TYPES, feedItemSchema, loadFeed } from "../lib/feed";
import { logger } from "../lib/posthog";
import { notPlatformClub } from "../lib/public-club";
import { redis } from "../lib/redis";
import { logoTileResponseSchema } from "../lib/schemas";

const STATS_CACHE_KEY = "public:stats";
const STATS_CACHE_TTL = 600;

/** Enough for the three clamped lines the map panel shows, and no more. */
const MAP_DESCRIPTION_CHARS = 240;

const publicRouter = new Router();

function cachedJson<T>(data: T, cacheControl: string): Response {
	return new Response(JSON.stringify(data), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": cacheControl,
		},
	});
}

publicRouter.get(
	"/public/clubs/map",
	async ({ context }) => {
		// Check ONLY_VERIFIED_CLUBS_VISIBLE feature flag
		const onlyVerifiedClubs = await isFeatureEnabled("ONLY_VERIFIED_CLUBS_VISIBLE");

		const whereConditions = [
			eq(club.isPrivate, false),
			sql`(${club.banned} = false OR ${club.banned} IS NULL)`,
			sql`${club.latitude} IS NOT NULL`,
			sql`${club.longitude} IS NOT NULL`,
			notPlatformClub(),
		];

		if (onlyVerifiedClubs) {
			whereConditions.push(eq(club.verified, true));
		}

		const memberCounts = db
			.select({ clubId: clubMembership.clubId, count: count().as("member_count") })
			.from(clubMembership)
			.where(eq(clubMembership.status, "ACTIVE"))
			.groupBy(clubMembership.clubId)
			.as("map_member_counts");

		const clubs = await db
			.select({
				id: club.id,
				name: club.name,
				slug: club.slug,
				logo: club.logo,
				logoTile: club.logoTile,
				headerImage: club.headerImage,
				latitude: club.latitude,
				longitude: club.longitude,
				location: club.location,
				city: club.city,
				citySlug: club.citySlug,
				countryId: club.countryId,
				memberCount: sql<number>`COALESCE(${memberCounts.count}, 0)`.mapWith(Number),
				// The map panel only ever shows three clamped lines, and this payload is
				// every public club at once — a full description per club would multiply
				// the response for text nobody reads here.
				description: sql<string | null>`left(${club.description}, ${sql.raw(String(MAP_DESCRIPTION_CHARS))})`,
				verified: club.verified,
				dateFounded: club.dateFounded,
				website: club.website,
				instagramUsername: club.instagramUsername,
				contactEmail: club.contactEmail,
				contactPhone: club.contactPhone,
				// In at least one alliance, by the join table or the legacy flag. Built
				// with `exists()` rather than a raw subquery so drizzle qualifies the
				// correlated `Club.id` — unqualified, it binds to ClubAlliance's own id.
				isAllied: sql<boolean>`(${club.isAllied} OR ${exists(
					db.select({ n: sql`1` }).from(clubAlliance).where(eq(clubAlliance.clubId, club.id)),
				)})`,
			})
			.from(club)
			.leftJoin(memberCounts, eq(club.id, memberCounts.clubId))
			.where(and(...whereConditions));

		logger.emit({
			severityText: "info",
			body: "Retrieved clubs for map",
			attributes: {
				club_count: clubs.length,
				only_verified: onlyVerifiedClubs,
				request_id: context.requestId,
			},
		});

		return cachedJson({ clubs }, "public, max-age=300, stale-while-revalidate=1800");
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Get clubs for map",
			description: "Get public clubs with coordinates for map display",
			response: {
				200: z.object({
					clubs: z.array(
						z.object({
							id: z.string(),
							name: z.string(),
							slug: z.string().nullable(),
							logo: z.string().nullable(),
							logoTile: logoTileResponseSchema,
							headerImage: z.string().nullable(),
							latitude: z.number().nullable(),
							longitude: z.number().nullable(),
							location: z.string().nullable(),
							city: z.string().nullable(),
							citySlug: z.string().nullable(),
							countryId: z.number().nullable(),
							memberCount: z.number().describe("Active members"),
							description: z.string().nullable(),
							verified: z.boolean(),
							dateFounded: z.string().nullable(),
							website: z.string().nullable(),
							instagramUsername: z.string().nullable(),
							contactEmail: z.string().nullable(),
							contactPhone: z.string().nullable(),
							isAllied: z.boolean(),
						}),
					),
				}),
			},
		},
	},
);

publicRouter.get(
	"/public/sitemap/clubs",
	async () => {
		const onlyVerifiedClubs = await isFeatureEnabled("ONLY_VERIFIED_CLUBS_VISIBLE");

		const whereConditions = [
			eq(club.isPrivate, false),
			or(eq(club.banned, false), sql`${club.banned} IS NULL`),
			notPlatformClub(),
		];

		if (onlyVerifiedClubs) {
			whereConditions.push(eq(club.verified, true));
		}

		const clubs = await db
			.select({
				id: club.id,
				slug: club.slug,
				updatedAt: club.updatedAt,
			})
			.from(club)
			.where(and(...whereConditions));

		return cachedJson({ clubs }, "public, max-age=3600, stale-while-revalidate=86400");
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Get clubs for sitemap",
			description: "Get all public clubs for sitemap generation",
			response: {
				200: z.object({
					clubs: z.array(
						z.object({
							id: z.string(),
							slug: z.string().nullable(),
							updatedAt: z.string(),
						}),
					),
				}),
			},
		},
	},
);

publicRouter.get(
	"/public/sitemap/events",
	async () => {
		const events = await db
			.select({
				id: event.id,
				slug: event.slug,
				updatedAt: event.updatedAt,
			})
			.from(event)
			.where(
				and(
					eq(event.isPrivate, false),
					sql`
						EXISTS (
							SELECT 1
							FROM "Club" c
							WHERE c."id" = ${event.clubId}
							AND c."isPrivate" = false
						)
					`,
				),
			);

		return cachedJson({ events }, "public, max-age=3600, stale-while-revalidate=86400");
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Get events for sitemap",
			description: "Get all public events for sitemap generation",
			response: {
				200: z.object({
					events: z.array(
						z.object({
							id: z.string(),
							slug: z.string().nullable(),
							updatedAt: z.string(),
						}),
					),
				}),
			},
		},
	},
);

publicRouter.get(
	"/public/sitemap/users",
	async () => {
		const users = await db
			.select({
				id: user.id,
				slug: user.slug,
				updatedAt: user.updatedAt,
			})
			.from(user)
			.where(and(eq(user.isPrivate, false), or(eq(user.banned, false), sql`${user.banned} IS NULL`)));

		return cachedJson({ users }, "public, max-age=3600, stale-while-revalidate=86400");
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Get users for sitemap",
			description: "Get all public users for sitemap generation",
			response: {
				200: z.object({
					users: z.array(
						z.object({
							id: z.string(),
							slug: z.string().nullable(),
							updatedAt: z.string(),
						}),
					),
				}),
			},
		},
	},
);

/** Descriptions are prose of unbounded length; llms-full.txt wants a gist, not the essay. */
const LLMS_DESCRIPTION_LIMIT = 300;

publicRouter.get(
	"/public/llms",
	async () => {
		// Visibility filters are duplicated from the `/public/sitemap/*` handlers above
		// rather than shared, deliberately: this endpoint is served unauthenticated and
		// its output is cached publicly, so its filters must be readable in isolation.
		// Anything private, banned, or gated behind ONLY_VERIFIED_CLUBS_VISIBLE must
		// never reach it.
		const onlyVerifiedClubs = await isFeatureEnabled("ONLY_VERIFIED_CLUBS_VISIBLE");

		const clubWhere = [
			eq(club.isPrivate, false),
			or(eq(club.banned, false), sql`${club.banned} IS NULL`),
			notPlatformClub(),
		];
		if (onlyVerifiedClubs) {
			clubWhere.push(eq(club.verified, true));
		}

		const [clubs, events] = await Promise.all([
			db
				.select({
					id: club.id,
					slug: club.slug,
					name: club.name,
					description: club.description,
					location: club.location,
					verified: club.verified,
				})
				.from(club)
				.where(and(...clubWhere))
				.orderBy(club.name),
			db
				.select({
					id: event.id,
					slug: event.slug,
					name: event.name,
					description: event.description,
					location: event.location,
					dateStart: event.dateStart,
					dateEnd: event.dateEnd,
				})
				.from(event)
				.where(
					and(
						eq(event.isPrivate, false),
						sql`
							EXISTS (
								SELECT 1
								FROM "Club" c
								WHERE c."id" = ${event.clubId}
								AND c."isPrivate" = false
							)
						`,
					),
				)
				.orderBy(event.dateStart),
		]);

		const truncate = (value: string | null) =>
			value && value.length > LLMS_DESCRIPTION_LIMIT
				? `${value.slice(0, LLMS_DESCRIPTION_LIMIT).trimEnd()}…`
				: value;

		return cachedJson(
			{
				clubs: clubs.map((c) => ({ ...c, description: truncate(c.description) })),
				events: events.map((e) => ({ ...e, description: truncate(e.description) })),
			},
			"public, max-age=3600, stale-while-revalidate=86400",
		);
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Get clubs and events for llms-full.txt",
			description: "Public clubs and events with names and summaries, for LLM-facing site indexes",
			response: {
				200: z.object({
					clubs: z.array(
						z.object({
							id: z.string(),
							slug: z.string().nullable(),
							name: z.string(),
							description: z.string().nullable(),
							location: z.string().nullable(),
							verified: z.boolean(),
						}),
					),
					events: z.array(
						z.object({
							id: z.string(),
							slug: z.string().nullable(),
							name: z.string(),
							description: z.string().nullable(),
							location: z.string().nullable(),
							dateStart: z.string(),
							dateEnd: z.string().nullable(),
						}),
					),
				}),
			},
		},
	},
);

/**
 * The city landing pages are only worth generating where there is something to
 * land on. A single club reads as an empty page to a visitor and as thin content
 * to a crawler, so a city has to clear this bar before it gets a page of its own.
 */
const MIN_CLUBS_PER_CITY = 2;

/**
 * The other way in: a club that is verified, or that an alliance has taken on,
 * is substantial enough to be worth a page on its own — so one of those lets a
 * city through even when it is the only club there. The unqualified single-club
 * city is still the case `MIN_CLUBS_PER_CITY` keeps out.
 */
const notableClub = sql`(${club.verified} = true or exists (select 1 from ${clubAlliance} where ${clubAlliance.clubId} = ${club.id}))`;

/**
 * Visibility filters for the city endpoints. Duplicated from `/public/llms`
 * above for the same reason: these are served unauthenticated and cached
 * publicly, so what they may expose has to be readable without following a
 * helper somewhere else.
 */
async function publicClubConditions() {
	const conditions = [
		eq(club.isPrivate, false),
		or(eq(club.banned, false), sql`${club.banned} IS NULL`),
		notPlatformClub(),
	];
	if (await isFeatureEnabled("ONLY_VERIFIED_CLUBS_VISIBLE")) {
		conditions.push(eq(club.verified, true));
	}
	return conditions;
}

publicRouter.get(
	"/public/cities",
	async () => {
		const cities = await db
			.select({
				// `min` picks one spelling deterministically now that the group is the slug;
				// post-migration both columns are copies of one `City` row, so there is only
				// ever one spelling to pick.
				city: sql<string | null>`min(${club.city})`,
				citySlug: club.citySlug,
				clubCount: count(club.id),
			})
			.from(club)
			.where(and(sql`${club.citySlug} IS NOT NULL`, ...(await publicClubConditions())))
			// Grouped by slug alone, because the slug is what the detail route and the
			// sitemap key off. Grouping by the display name too would split one page's
			// count across two rows the moment two clubs disagreed about the spelling,
			// and drop a city that really does clear the bar.
			.groupBy(club.citySlug)
			.having(sql`count(${club.id}) >= ${MIN_CLUBS_PER_CITY} or count(case when ${notableClub} then 1 end) >= 1`)
			.orderBy(sql`min(${club.city})`);

		return cachedJson(
			{
				// `city`/`citySlug` are non-null by the WHERE clause, but Drizzle types them
				// from the nullable column; the filter re-establishes that for the schema.
				cities: cities.flatMap((row) =>
					row.city && row.citySlug
						? [{ city: row.city, citySlug: row.citySlug, clubCount: row.clubCount }]
						: [],
				),
			},
			"public, max-age=3600, stale-while-revalidate=86400",
		);
	},
	{
		schema: {
			tags: ["Public"],
			summary: "List cities with clubs",
			description: `Cities that have at least ${MIN_CLUBS_PER_CITY} public clubs, or at least one verified or allied club, with their club counts`,
			response: {
				200: z.object({
					cities: z.array(
						z.object({
							city: z.string(),
							citySlug: z.string(),
							clubCount: z.number(),
						}),
					),
				}),
			},
			mcpTool: {
				name: "list_cities",
				description:
					"List cities that have an airsoft scene on the platform, with club counts. Pass a returned citySlug to get_city for that city's clubs and events. For the seeded city reference data used when setting a club's location, use search_cities instead.",
			},
		},
	},
);

publicRouter.get(
	"/public/cities/:citySlug",
	async ({ params }) => {
		// The route cannot match without the segment; the narrowing is for the types,
		// which carry every path param as optional.
		const citySlug = params.citySlug ?? "";
		const clubConditions = await publicClubConditions();

		const memberCountSubquery = db
			.select({
				clubId: clubMembership.clubId,
				count: count().as("member_count"),
			})
			.from(clubMembership)
			.where(eq(clubMembership.status, "ACTIVE"))
			.groupBy(clubMembership.clubId)
			.as("member_counts");

		const clubs = await db
			.select({
				id: club.id,
				slug: club.slug,
				name: club.name,
				description: club.description,
				location: club.location,
				city: club.city,
				logo: club.logo,
				logoTile: club.logoTile,
				latitude: club.latitude,
				longitude: club.longitude,
				verified: club.verified,
				updatedAt: club.updatedAt,
				memberCount: sql<number>`COALESCE(${memberCountSubquery.count}, 0)`,
			})
			.from(club)
			.leftJoin(memberCountSubquery, eq(club.id, memberCountSubquery.clubId))
			.where(and(eq(club.citySlug, citySlug), ...clubConditions))
			.orderBy(club.name);

		// The city row owns the country: a club's own countryId is optional and can disagree with its city.
		const [cityCountry] = await db
			.select({ name: country.name, translations: country.translations })
			.from(city)
			.innerJoin(country, eq(city.countryId, country.id))
			.where(eq(city.slug, citySlug))
			.limit(1);

		// Events inherit their city from the club running them: an event has no city
		// of its own, and the club's is the one a visitor searched for.
		const events = await db
			.select({
				id: event.id,
				slug: event.slug,
				name: event.name,
				description: event.description,
				location: event.location,
				dateStart: event.dateStart,
				dateEnd: event.dateEnd,
				clubName: club.name,
			})
			.from(event)
			.innerJoin(club, eq(event.clubId, club.id))
			.where(and(eq(event.isPrivate, false), eq(club.citySlug, citySlug), ...clubConditions))
			.orderBy(event.dateStart);

		return cachedJson(
			{
				city: clubs[0]?.city ?? null,
				citySlug,
				country: cityCountry
					? {
							name: cityCountry.name,
							translations: (cityCountry.translations as Record<string, string> | null) ?? null,
						}
					: null,
				clubs: clubs.map(({ city: _city, memberCount, ...rest }) => ({
					...rest,
					_count: { members: Number(memberCount) },
				})),
				events,
			},
			"public, max-age=3600, stale-while-revalidate=86400",
		);
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Get a city's clubs and events",
			description: "Public clubs based in a city, plus the events those clubs are running",
			params: z.object({
				citySlug: z.string(),
			}),
			response: {
				200: z.object({
					city: z.string().nullable(),
					citySlug: z.string(),
					country: z
						.object({ name: z.string(), translations: z.record(z.string(), z.string()).nullable() })
						.nullable(),
					clubs: z.array(
						z.object({
							id: z.string(),
							slug: z.string().nullable(),
							name: z.string(),
							description: z.string().nullable(),
							location: z.string().nullable(),
							logo: z.string().nullable(),
							logoTile: logoTileResponseSchema,
							latitude: z.number().nullable(),
							longitude: z.number().nullable(),
							verified: z.boolean(),
							updatedAt: z.string(),
							_count: z.object({
								members: z.number(),
							}),
						}),
					),
					events: z.array(
						z.object({
							id: z.string(),
							slug: z.string().nullable(),
							name: z.string(),
							description: z.string().nullable(),
							location: z.string().nullable(),
							dateStart: z.string(),
							dateEnd: z.string().nullable(),
							clubName: z.string(),
						}),
					),
				}),
			},
			mcpTool: {
				name: "get_city",
				description:
					"Get the public clubs based in a city and the events those clubs are running. Takes a citySlug from list_cities.",
			},
		},
	},
);

publicRouter.get(
	"/public/stats",
	async () => {
		try {
			const cached = await redis.get(STATS_CACHE_KEY);
			if (cached) {
				return cachedJson(JSON.parse(cached), "public, max-age=3600, stale-while-revalidate=86400");
			}
		} catch (error) {
			logger.emit({
				severityText: "error",
				body: "Error reading stats from cache",
				attributes: { error: error instanceof Error ? error.message : String(error) },
			});
		}

		// Public figures only: private clubs and users, and events that are private or belong to a private club, are not counted.
		const [clubCountRow] = await db
			.select({ value: count() })
			.from(club)
			.where(and(eq(club.isPrivate, false), notPlatformClub()));
		const [eventCountRow] = await db
			.select({ value: count() })
			.from(event)
			.innerJoin(club, eq(event.clubId, club.id))
			.where(and(eq(event.isPrivate, false), eq(club.isPrivate, false)));
		const [userCountRow] = await db.select({ value: count() }).from(user).where(eq(user.isPrivate, false));

		const stats = {
			stats: {
				clubs: Number(clubCountRow?.value ?? 0),
				events: Number(eventCountRow?.value ?? 0),
				players: Number(userCountRow?.value ?? 0),
			},
		};

		try {
			await redis.setex(STATS_CACHE_KEY, STATS_CACHE_TTL, JSON.stringify(stats));
		} catch (error) {
			logger.emit({
				severityText: "error",
				body: "Error caching stats",
				attributes: { error: error instanceof Error ? error.message : String(error) },
			});
		}

		return cachedJson(stats, "public, max-age=3600, stale-while-revalidate=86400");
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Public platform counts",
			description:
				"Aggregated counts of public clubs, public events and public player profiles for marketing display",
			response: {
				200: z.object({
					stats: z.object({
						clubs: z.number(),
						events: z.number(),
						players: z.number(),
					}),
				}),
			},
			mcpTool: {
				name: "get_platform_stats",
				description: "Total number of clubs, events, and player profiles on the platform.",
			},
		},
	},
);

publicRouter.get("/public/feed", async ({ query, response }) => response.json(await loadFeed(query)), {
	cache: { key: "public:feed", ttl: 60, varyByQuery: ["type", "cursor", "limit"] },
	schema: {
		tags: ["Public"],
		summary: "Home community feed",
		description:
			"One time-ordered list (newest first) of new public games (events that have not finished), public club posts, public reviews of clubs, events and players (only when the REVIEWS feature flag is on; a player review needs a public reviewed player and a public author), new public clubs, and public clubs that joined an alliance. " +
			"Types: `all`, `games`, `posts`, `reviews` (club, event and player reviews) and `clubs` (new clubs and alliance joins). " +
			"Each item has a `kind` (`game`, `post`, `review`, `player_review`, `club` or `alliance`) and only public fields. Page with `nextCursor`: pass it as `cursor` to get the next page; it is null on the last page. Cached for 60 seconds and busted when events, posts, reviews, clubs or alliances change.",
		query: z.object({
			type: z.enum(FEED_TYPES).optional().default("all"),
			cursor: z.string().max(500).optional(),
			limit: z.coerce.number().int().min(1).max(50).optional().default(20),
		}),
		response: {
			200: z.object({
				items: z.array(feedItemSchema),
				nextCursor: z.string().nullable(),
			}),
		},
	},
});

publicRouter.get(
	"/public/feature-flags",
	async ({ context }) => {
		const flags = await db
			.select({
				name: featureFlag.name,
				enabled: featureFlag.enabled,
			})
			.from(featureFlag)
			.where(eq(featureFlag.enabled, true));

		logger.emit({
			severityText: "info",
			body: "Retrieved feature flags",
			attributes: {
				flag_count: flags.length,
				flags: flags.map((f) => f.name),
				request_id: context.requestId,
			},
		});

		return cachedJson({ featureFlags: flags }, "public, max-age=300, stale-while-revalidate=1800");
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Get enabled feature flags",
			description: "Get all enabled feature flags for frontend consumption",
			response: {
				200: z.object({
					featureFlags: z.array(
						z.object({
							name: z.string(),
							enabled: z.boolean(),
						}),
					),
				}),
			},
		},
	},
);

/** The picker shows a short list; a longer one is noise, not choice. */
const CITY_SEARCH_LIMIT = 20;

publicRouter.get(
	"/public/city-search",
	async ({ query }) => {
		// Not "/public/cities/search": that path would be shadowed by, or shadow,
		// "/public/cities/:citySlug" depending on match order.
		const term = (query.q ?? "").trim();
		if (term.length === 0) {
			return cachedJson({ cities: [] }, "public, max-age=60");
		}

		// The term goes into an ILIKE pattern, so its wildcards have to stop being
		// wildcards — otherwise a user typing "%" matches every city in the country.
		const escaped = term.replace(/[\\%_]/g, (char) => `\\${char}`);
		const prefix = `${escaped}%`;

		const conditions = [eq(city.enabled, true)];
		if (query.countryId !== undefined) {
			conditions.push(eq(city.countryId, query.countryId));
		}
		// Prefix match finds what someone is part-way through typing; trigram
		// similarity covers the diacritics and typos ("zivinice", "sarajevu") that a
		// prefix never will. Both are served by "City_name_trgm_idx" — a plain
		// sequential scan over 148k rows per keystroke is not an option.
		conditions.push(or(ilike(city.name, prefix), sql`${city.name} % ${term}`) as SQL);

		const cities = await db
			.select({
				id: city.id,
				name: city.name,
				slug: city.slug,
				stateCode: city.stateCode,
				countryId: city.countryId,
			})
			.from(city)
			.where(and(...conditions))
			// What someone is typing the start of should outrank a fuzzy match, and
			// between two equally similar names the shorter one is the one they meant.
			.orderBy(
				sql`(${city.name} ILIKE ${prefix}) DESC`,
				sql`similarity(${city.name}, ${term}) DESC`,
				sql`length(${city.name}) ASC`,
			)
			.limit(CITY_SEARCH_LIMIT);

		return cachedJson({ cities }, "public, max-age=3600, stale-while-revalidate=86400");
	},
	{
		schema: {
			tags: ["Public"],
			summary: "Search cities",
			description:
				"Search the seeded city reference data by name, optionally within one country. Returns the city IDs the club settings form writes.",
			query: z.object({
				q: z.string().max(100).optional().describe("Name to search for. An empty term returns nothing."),
				countryId: z.coerce.number().optional().describe("Restrict the search to one country."),
			}),
			response: {
				200: z.object({
					cities: z.array(
						z.object({
							id: z.number(),
							name: z.string(),
							slug: z.string(),
							stateCode: z.string().nullable(),
							countryId: z.number(),
						}),
					),
				}),
			},
			mcpTool: {
				name: "search_cities",
				description:
					"Search the seeded city reference data by name, optionally within one country. Use this to resolve the cityId a club's location is set to. For cities that actually have clubs on the platform, use list_cities.",
			},
		},
	},
);

export { publicRouter };
