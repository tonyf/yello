function siblingHref(path: string, service: "web" | "docs") {
	if (!import.meta.env.DEV) return path;

	const url = new URL(window.location.href);

	if (!url.hostname.includes("site.yello.dev")) return path;

	url.hostname = url.hostname.replace("site.yello.dev", `${service}.yello.dev`);
	url.pathname = path;
	url.search = "";
	url.hash = "";

	return url.toString();
}

export const appHref = (path: string) => siblingHref(path, "web");

export const docsHref = (path: string) => siblingHref(path, "docs");
