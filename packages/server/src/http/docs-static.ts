export function getDocsResponseHeaders(path: string) {
	if (path.includes("/assets/")) {
		return {
			"Cache-Control": "public, max-age=31536000, immutable",
		};
	}

	return {
		"Cache-Control": path.endsWith(".html") ? "no-cache" : "public, max-age=300",
		...(path.endsWith("/api/search") ? { "Content-Type": "application/json; charset=utf-8" } : {}),
	};
}

export function rewriteDocsRequestPath(path: string) {
	if (path === "/api/search") return path;
	const lastSegment = path.slice(path.lastIndexOf("/") + 1);
	if (lastSegment.includes(".")) return path;
	return `${path.replace(/\/$/, "")}/index.html`;
}
