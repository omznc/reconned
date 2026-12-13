import { expect, test } from "bun:test";
import { withUtmSource } from "./utm";

test("adds utm_source to an external link", () => {
	expect(withUtmSource("https://club.ba")).toBe("https://club.ba/?utm_source=reconned.com");
	expect(withUtmSource("https://notreconned.com")).toBe("https://notreconned.com/?utm_source=reconned.com");
	expect(withUtmSource("https://club.ba/a?x=1#top")).toBe("https://club.ba/a?x=1&utm_source=reconned.com#top");
});

test("keeps an existing utm_source, own links, other schemes and bad input", () => {
	expect(withUtmSource("https://club.ba/?utm_source=x")).toBe("https://club.ba/?utm_source=x");
	expect(withUtmSource("https://reconned.com/clubs")).toBe("https://reconned.com/clubs");
	expect(withUtmSource("https://api.reconned.com/docs")).toBe("https://api.reconned.com/docs");
	expect(withUtmSource("mailto:a@b.c")).toBe("mailto:a@b.c");
	expect(withUtmSource("not a url")).toBe("not a url");
});
