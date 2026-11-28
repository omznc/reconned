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

/**
 * Fixed-window limit for sensitive better-auth POST paths. The counter is checked and raised in one
 * step before the handler runs, so parallel requests cannot pass the limit. The key is created with
 * its TTL first, so INCR can never leave a key without an expiry. Fails open if Redis is down.
 * Returns a 429 response, or null to let the request through.
 */
export async function authRateLimit(request: Request): Promise<Response | null> {
	const path = new URL(request.url).pathname.slice(AUTH_PREFIX.length);
	const rule = request.method === "POST" ? RULES[path] : undefined;
	const clientKey = rateLimitKey(request);
	if (!rule || clientKey.startsWith(RATE_LIMIT_BYPASS_PREFIX)) {
		return null;
	}

	const key = `${clientKey}:auth:${path}`;
	try {
		await redis.send("SET", [key, "0", "EX", String(rule.window), "NX"]);
		if ((await redis.incr(key)) <= rule.max) {
			return null;
		}
		const ttl = await redis.ttl(key);
		return new Response(JSON.stringify({ error: "Too many requests" }), {
			status: 429,
			headers: { "Content-Type": "application/json", "Retry-After": String(ttl > 0 ? ttl : rule.window) },
		});
	} catch (error) {
		logger.emit({
			severityText: "error",
			body: "Auth rate limit check failed",
			attributes: { error: error instanceof Error ? error.message : String(error) },
		});
		return null;
	}
}
