type DocsHeaders = { "Cache-Control": string; "Content-Type"?: string };

export function getDocsResponseHeaders(path: string) {
	if (path.includes("/assets/")) {
		return {
			"Cache-Control": "public, max-age=31536000, immutable",
		};
	}

	const headers: DocsHeaders = {
		"Cache-Control": path.endsWith(".html") ? "no-cache" : "public, max-age=300",
	};

	if (path.endsWith("/api/search")) headers["Content-Type"] = "application/json; charset=utf-8";

	return headers;
}

export function rewriteDocsRequestPath(path: string) {
	if (path === "/api/search") return path;
	const lastSegment = path.slice(path.lastIndexOf("/") + 1);

	if (lastSegment.includes(".")) return path;

	return `${path.replace(/\/$/, "")}/index.html`;
}
