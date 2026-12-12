// Send the sitemap URLs that changed in the last hours to IndexNow (Bing, Yandex, Seznam and others).
// Cloudflare Crawler Hints pings only for pages that it sees change in its cache. A new club or
// event page that nobody opened yet needs this job. Run: bun apps/web/scripts/indexnow.ts
const HOST = "reconned.com";
const KEY = "b41bea64b4ae15c598755fe2b6901fe3";
const WINDOW_HOURS = Number(process.env.INDEXNOW_WINDOW_HOURS ?? 3);

/** The page URL and its language alternates for each sitemap entry with a lastmod at or after `since`. */
export function changedUrls(sitemap: string, since: Date): string[] {
	const urls = new Set<string>();
	for (const [entry] of sitemap.matchAll(/<url>[\s\S]*?<\/url>/g)) {
		const lastmod = entry.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1];
		if (!lastmod || new Date(lastmod) < since) continue;
		for (const [, url] of entry.matchAll(/(?:<loc>|href=")([^<"]+)/g)) {
			if (url) urls.add(url);
		}
	}
	return [...urls];
}

if (import.meta.main) {
	if (!Number.isFinite(WINDOW_HOURS))
		throw new Error(`Bad INDEXNOW_WINDOW_HOURS: ${process.env.INDEXNOW_WINDOW_HOURS}`);
	const sitemapRes = await fetch(`https://${HOST}/sitemap.xml`);
	if (!sitemapRes.ok) throw new Error(`Sitemap fetch failed: HTTP ${sitemapRes.status}`);
	const sitemap = await sitemapRes.text();
	const urlList = changedUrls(sitemap, new Date(Date.now() - WINDOW_HOURS * 3_600_000));
	if (urlList.length === 0) {
		console.log("IndexNow: no changed URLs");
		process.exit(0);
	}
	// shortcut: IndexNow takes at most 10,000 URLs in one request; the sitemap has about 230 entries.
	const res = await fetch("https://api.indexnow.org/indexnow", {
		method: "POST",
		headers: { "content-type": "application/json; charset=utf-8" },
		body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `https://${HOST}/${KEY}.txt`, urlList }),
	});
	console.log(`IndexNow: sent ${urlList.length} URLs, HTTP ${res.status}`);
	if (!res.ok) process.exit(1);
}
