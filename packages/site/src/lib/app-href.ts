function siblingHref(path: string, service: "web" | "docs") {
	if (!import.meta.env.DEV) return path;

	const url = new URL(window.location.href);

	if (!url.hostname.includes("site.yello.dev")) {
		const configured = service === "web" ? import.meta.env.VITE_APP_ORIGIN : import.meta.env.VITE_DOCS_ORIGIN;
		return new URL(path, configured || "https://yello.sh").toString();
	}

	url.hostname = url.hostname.replace("site.yello.dev", `${service}.yello.dev`);
	url.pathname = path;
	url.search = "";
	url.hash = "";

	return url.toString();
}

export const appHref = (path: string) => siblingHref(path, "web");

export const docsHref = (path: string) => siblingHref(path, "docs");
