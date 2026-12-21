import { expect, test } from "bun:test";
import { generateHreflangAlternatesForSluggableEntity, generatePageLanguages } from "./utils";

test("each alternate of a slugged entity is the canonical URL of its page, and x-default is English", () => {
	const fromEn = generateHreflangAlternatesForSluggableEntity("https://x.test", "/clubs", "id1", "en", "beta");
	const fromBs = generateHreflangAlternatesForSluggableEntity("https://x.test", "/clubs", "id1", "bs", "beta");
	expect(fromEn).toEqual(fromBs);
	expect(fromBs).toEqual({
		en: "https://x.test/en/clubs/beta",
		bs: "https://x.test/clubs/beta",
		sr: "https://x.test/sr/clubs/beta",
		"x-default": "https://x.test/en/clubs/beta",
	});
	expect(generatePageLanguages("https://x.test", "/", "bs")["x-default"]).toBe("https://x.test/en");
});
