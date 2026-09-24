export function publicSiteUrl(path: string) {
	if (!import.meta.env.DEV) return path;

	const url = new URL(window.location.href);

	if (!url.hostname.includes("web.yello.dev")) return path;

	url.hostname = url.hostname.replace("web.yello.dev", "site.yello.dev");
	url.pathname = path;
	url.search = "";
	url.hash = "";

	return url.toString();
}
