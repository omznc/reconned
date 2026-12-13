/** Tags an outbound http(s) link with utm_source=reconned.com, so the target site sees where the visit came from. */
export function withUtmSource(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return url;
	}
	if (!parsed.protocol.startsWith("http") || parsed.hostname.endsWith("reconned.com")) {
		return url;
	}
	if (!parsed.searchParams.has("utm_source")) {
		parsed.searchParams.set("utm_source", "reconned.com");
	}
	return parsed.toString();
}
