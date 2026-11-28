import { RATE_LIMIT_BYPASS_PREFIX, rateLimitKey } from "./cache";
import { logger } from "./posthog";
import { redis } from "./redis";

const AUTH_PREFIX = "/api/auth";

const RULES: Record<string, { window: number; max: number }> = {
	"/sign-in/email": { window: 60, max: 10 },
	"/sign-up/email": { window: 60, max: 10 },
	"/request-password-reset": { window: 600, max: 3 },
	"/reset-password": { window: 600, max: 10 },
	"/send-verification-email": { window: 60, max: 3 },
	"/two-factor/verify-totp": { window: 60, max: 10 },
	"/two-factor/verify-backup-code": { window: 60, max: 10 },
};

// Raises the counter and makes sure the key has an expiry, even if the key was evicted or lost
// its TTL. Returns the count and the remaining TTL in seconds.
const INCR_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("TTL", KEYS[1])
if count == 1 or ttl < 0 then
	redis.call("EXPIRE", KEYS[1], ARGV[1])
	ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

/**
 * Same path rules as better-auth (trailing slashes removed), plus repeated slashes collapsed,
 * because its router accepts a double slash too.
 */
function normalizeAuthPath(pathname: string): string {
	return pathname
		.slice(AUTH_PREFIX.length)
		.replace(/\/{2,}/g, "/")
		.replace(/\/+$/, "");
}

/**
 * Fixed-window limit for sensitive better-auth POST paths. The counter is raised and the expiry is
 * set in one Lua script before the handler runs, so parallel requests cannot pass the limit and a
 * key cannot stay without an expiry. Fails open if Redis is down.
 * Returns a 429 response, or null to let the request through.
 */
export async function authRateLimit(request: Request): Promise<Response | null> {
	const path = normalizeAuthPath(new URL(request.url).pathname);
	const rule = request.method === "POST" ? RULES[path] : undefined;
	const clientKey = rateLimitKey(request);
	if (!rule || clientKey.startsWith(RATE_LIMIT_BYPASS_PREFIX)) {
		return null;
	}

	try {
		const [count, ttl] = (await redis.send("EVAL", [
			INCR_SCRIPT,
			"1",
			`${clientKey}:auth:${path}`,
			String(rule.window),
		])) as [number, number];
		if (count <= rule.max) {
			return null;
		}
		// Same body shape as better-auth errors, because its clients read `message`.
		return new Response(
			JSON.stringify({ message: "Too many requests. Try again later.", code: "TOO_MANY_REQUESTS" }),
			{
				status: 429,
				headers: { "Content-Type": "application/json", "Retry-After": String(ttl > 0 ? ttl : rule.window) },
			},
		);
	} catch (error) {
		logger.emit({
			severityText: "error",
			body: "Auth rate limit check failed",
			attributes: { error: error instanceof Error ? error.message : String(error) },
		});
		return null;
	}
}
