import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const portlessRouteSchema = z.object({ hostname: z.string(), port: z.number().int().positive() });

type PortlessRoute = z.infer<typeof portlessRouteSchema>;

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

		return parsed.flatMap((route) => {
			const result = portlessRouteSchema.safeParse(route);

			return result.success ? [result.data] : [];
		});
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

	// The Portless proxy terminates TLS; backends serve plain HTTP/WS on
	// loopback. Downgrade so direct loopback clients (Bun S3, fetch) don't
	// attempt a TLS handshake against a plaintext server.
	if (url.protocol === "https:") {
		url.protocol = "http:";
	} else if (url.protocol === "wss:") {
		url.protocol = "ws:";
	}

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
