import { describe, expect, test } from "bun:test";
import { CAPTCHA_HEADER, createUser, freshIp } from "../helpers/auth";
import { BASE_URL } from "../helpers/env";

function post(path: string, ip: Record<string, string>, body: unknown): Promise<Response> {
	return fetch(`${BASE_URL}/api/auth${path}`, {
		method: "POST",
		headers: { "content-type": "application/json", ...ip },
		body: JSON.stringify(body),
	});
}

describe("auth rate limit", () => {
	test("password reset request returns 429 after 3 calls from one IP", async () => {
		const ip = freshIp();
		const body = { email: `test-${crypto.randomUUID()}@example.com`, redirectTo: "/reset-password" };
		for (let i = 0; i < 3; i++) {
			expect((await post("/request-password-reset", ip, body)).status).not.toBe(429);
		}
		expect((await post("/request-password-reset", ip, body)).status).toBe(429);
		// A different client IP is not affected.
		expect((await post("/request-password-reset", freshIp(), body)).status).not.toBe(429);
	});

	test("get-session is never limited", async () => {
		const user = await createUser();
		const ip = freshIp();
		for (let i = 0; i < 150; i++) {
			const response = await fetch(`${BASE_URL}/api/auth/get-session`, {
				headers: { cookie: user.cookie, ...ip },
			});
			expect(response.status).toBe(200);
		}
	});

	test("30 parallel password reset requests pass at most 3 times", async () => {
		const ip = freshIp();
		const body = { email: `test-${crypto.randomUUID()}@example.com`, redirectTo: "/reset-password" };
		const responses = await Promise.all(
			Array.from({ length: 30 }, () => post("/request-password-reset", ip, body)),
		);
		expect(responses.filter((response) => response.status !== 429).length).toBeLessThanOrEqual(3);
	});

	test("verification email request returns 429 on the 4th call from one IP", async () => {
		const ip = freshIp();
		const body = { email: `test-${crypto.randomUUID()}@example.com` };
		for (let i = 0; i < 3; i++) {
			expect((await post("/send-verification-email", ip, body)).status).not.toBe(429);
		}
		const limited = await post("/send-verification-email", ip, body);
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
	});

	test("sign-in with a wrong credential returns 429 on the 11th call from one IP", async () => {
		const headers = { ...CAPTCHA_HEADER, ...freshIp() };
		const body = { email: `test-${crypto.randomUUID()}@example.com`, password: `bad-${crypto.randomUUID()}` };
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await post("/sign-in/email", headers, body)).status);
		}
		expect(statuses.slice(0, 10)).not.toContain(429);
		expect(statuses[10]).toBe(429);
	});

	test("429 body has a better-auth error shape", async () => {
		const ip = freshIp();
		const body = { email: `test-${crypto.randomUUID()}@example.com` };
		for (let i = 0; i < 3; i++) {
			await post("/send-verification-email", ip, body);
		}
		const limited = await post("/send-verification-email", ip, body);
		expect(limited.status).toBe(429);
		expect(await limited.json()).toEqual({
			message: "Too many requests. Try again later.",
			code: "TOO_MANY_REQUESTS",
		});
	});

	test("trailing slash and double slash variants share the sign-in bucket", async () => {
		const headers = { ...CAPTCHA_HEADER, ...freshIp() };
		const body = { email: `test-${crypto.randomUUID()}@example.com`, password: `bad-${crypto.randomUUID()}` };
		const paths = ["/sign-in/email", "/sign-in/email/", "//sign-in/email", "/sign-in//email", "/sign-in/email//"];
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await post(paths[i % paths.length] as string, headers, body)).status);
		}
		expect(statuses.slice(0, 10)).not.toContain(429);
		expect(statuses[10]).toBe(429);
	});
});
