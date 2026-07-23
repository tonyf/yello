import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type PortlessRoute = {
	hostname: string;
	port: number;
};

function getRoutesPath() {
	return join(process.env.PORTLESS_STATE_DIR || join(homedir(), ".portless"), "routes.json");
}

function readRoutes(): PortlessRoute[] {
	const routesPath = getRoutesPath();
	if (!existsSync(routesPath)) {
		return [];
	}

	try {
		const parsed = JSON.parse(readFileSync(routesPath, "utf8"));
		if (!Array.isArray(parsed)) {
			return [];
		}

		return parsed.filter(
			(route): route is PortlessRoute =>
				typeof route?.hostname === "string" &&
				typeof route?.port === "number" &&
				Number.isInteger(route.port) &&
				route.port > 0,
		);
	} catch {
		return [];
	}
}

/**
 * The worktree-effective hostname for a base hostname from `.env` (e.g.
 * `postgres.yello.dev.localhost` → `<branch>.postgres.yello.dev.localhost` in
 * a git worktree). `portless get` applies the branch prefix and returns the
 * canonical URL; null when Portless is unavailable or outside local dev.
 */
function getEffectiveHostname(hostname: string) {
	const baseName = hostname.split(".").slice(0, -1).join(".");
	if (!baseName) return null;

	const url = getPortlessPublicUrl(baseName);
	if (!url) return null;
	try {
		return new URL(url).hostname;
	} catch {
		return null;
	}
}

export function resolvePortlessUrl(rawUrl: string) {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return rawUrl;
	}

	const routes = readRoutes();
	const effectiveHostname = getEffectiveHostname(url.hostname);
	const route =
		routes.find((candidate) => candidate.hostname === effectiveHostname) ??
		routes.find((candidate) => candidate.hostname === url.hostname);
	if (!route) {
		return rawUrl;
	}

	url.hostname = "127.0.0.1";
	url.port = String(route.port);
	return url.toString();
}

function isDevRuntime() {
	const env = process.env.NODE_ENV;
	return env === undefined || env === "development";
}

const portlessUrlCache = new Map<string, string | null>();

/** Public proxy URL for a Portless app (`portless get <name>`); dev-only, cached, null on failure. */
function getPortlessPublicUrl(name: string) {
	if (!isDevRuntime()) return null;
	if (portlessUrlCache.has(name)) return portlessUrlCache.get(name) ?? null;

	let url: string | null = null;
	try {
		const output = execFileSync("portless", ["get", name], {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 3_000,
		}).trim();
		if (output) url = output;
	} catch {
		/* portless unavailable */
	}
	portlessUrlCache.set(name, url);
	return url;
}

/**
 * Public URL of the web app, for links the server hands to browsers (device authorization,
 * signup invites, notification emails).
 *
 * WEB_URL always wins. In local dev without it, ask Portless for the web app's public URL,
 * which is correct on any proxy port (:443 or custom). In production the server serves the
 * SPA on its own origin, so BETTER_AUTH_URL is the right fallback; the Vite default is last.
 */
export function getWebUrl() {
	return (
		process.env.WEB_URL ||
		getPortlessPublicUrl("web.yello.dev") ||
		process.env.BETTER_AUTH_URL ||
		"http://localhost:5173"
	);
}

/**
 * Dev-only trusted browser origins for the Portless proxy (web + api public URLs, whatever
 * port the proxy runs on). Empty outside local dev or when Portless is unavailable.
 */
export function getPortlessTrustedOrigins() {
	const origins = new Set<string>();
	for (const name of ["web.yello.dev", "api.yello.dev"]) {
		const url = getPortlessPublicUrl(name);
		if (!url) continue;
		try {
			origins.add(new URL(url).origin);
		} catch {
			/* skip malformed */
		}
	}
	return Array.from(origins);
}
