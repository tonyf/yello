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

export function resolvePortlessUrl(rawUrl: string) {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return rawUrl;
	}

	const route = readRoutes().find((candidate) => candidate.hostname === url.hostname);
	if (!route) {
		return rawUrl;
	}

	url.hostname = "127.0.0.1";
	url.port = String(route.port);
	return url.toString();
}
