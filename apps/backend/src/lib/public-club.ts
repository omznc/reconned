import { and, eq, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { club, user } from "../drizzle/schema";
import { isFeatureEnabled } from "./feature-flags";

/** The platform account hosts external events that have no real club. It is not a club and has no country. */
export const PLATFORM_CLUB_SLUG = "reconned";

export function isPlatformClub(slug: string | null): boolean {
	return slug === PLATFORM_CLUB_SLUG;
}

/** Excludes the platform club. Use it only where clubs are listed or counted, never where event visibility is decided. */
export function notPlatformClub(): SQL {
	return or(ne(club.slug, PLATFORM_CLUB_SLUG), isNull(club.slug)) as SQL;
}

/** Clubs that are not banned and, when the flag is on, verified. Private clubs are not excluded. */
export async function clubListedCondition(): Promise<SQL | undefined> {
	const onlyVerified = await isFeatureEnabled("ONLY_VERIFIED_CLUBS_VISIBLE");
	return and(
		or(eq(club.banned, false), sql`${club.banned} IS NULL`),
		onlyVerified ? eq(club.verified, true) : undefined,
	);
}

/** Clubs any visitor may see: public, not banned and, when the flag is on, verified. */
export async function publicClubCondition(): Promise<SQL | undefined> {
	return and(eq(club.isPrivate, false), await clubListedCondition());
}

/** Hides banned users from everyone except an admin. */
export function userNotBanned(viewer: { isAdmin?: boolean }): SQL | undefined {
	return viewer.isAdmin ? undefined : or(eq(user.banned, false), sql`${user.banned} IS NULL`);
}
