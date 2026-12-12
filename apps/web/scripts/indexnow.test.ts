import { expect, test } from "bun:test";
import { changedUrls } from "./indexnow";

const sitemap = `<urlset>
<url>
<loc>https://reconned.com/events/new-game</loc>
<xhtml:link rel="alternate" hreflang="en" href="https://reconned.com/en/events/new-game" />
<xhtml:link rel="alternate" hreflang="bs" href="https://reconned.com/events/new-game" />
<lastmod>2026-12-12T10:00:00.000Z</lastmod>
</url>
<url>
<loc>https://reconned.com/events/old-game</loc>
<lastmod>2026-11-01T10:00:00.000Z</lastmod>
</url>
<url>
<loc>https://reconned.com/no-date</loc>
</url>
</urlset>`;

test("keeps only entries changed since the date, with their alternates", () => {
	expect(changedUrls(sitemap, new Date("2026-12-12T09:00:00Z"))).toEqual([
		"https://reconned.com/events/new-game",
		"https://reconned.com/en/events/new-game",
	]);
});
