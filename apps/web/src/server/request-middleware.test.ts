import { describe, expect, test } from "bun:test";
import { handleEdgeRequest } from "./request-middleware";

const get = async (url: string, headers: Record<string, string> = {}) =>
	(await handleEdgeRequest(new Request(url, { headers }))).response;

describe("locale redirects", () => {
	test("default locale prefix moves permanently, with no scheme change", async () => {
		const response = await get("http://reconned.com/bs/clubs/city/sarajevo?x=1");
		expect(response?.status).toBe(308);
		expect(response?.headers.get("location")).toBe("/clubs/city/sarajevo?x=1");
	});

	test("cookie locale redirect stays temporary", async () => {
		const response = await get("http://reconned.com/clubs", { cookie: "NEXT_LOCALE=en" });
		expect(response?.status).toBe(307);
		expect(response?.headers.get("location")).toBe("/en/clubs");
	});

	test("a browser with only unsupported languages gets English", async () => {
		const response = await get("http://reconned.com/clubs", { "accept-language": "de-DE,de;q=0.9" });
		expect(response?.status).toBe(307);
		expect(response?.headers.get("location")).toBe("/en/clubs");
	});

	test("a crawler with no language header gets the page, with no redirect by country", async () => {
		expect(await get("http://reconned.com/clubs", { "CF-IPCountry": "US" })).toBeUndefined();
	});
});
