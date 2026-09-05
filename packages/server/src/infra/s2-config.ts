type Environment = Record<string, string | undefined>;

export const LOCAL_S2_ENDPOINT = "http://127.0.0.1:8080";
export const LOCAL_S2_BASIN = "yello-chats";

/** Require an explicit production endpoint so missing configuration never routes to hosted S2. */
export function getS2Config(env: Environment = process.env) {
	const production = env.NODE_ENV === "production";
	const endpoint = env.S2_BASIN_ENDPOINT || (production ? undefined : LOCAL_S2_ENDPOINT);
	const basin = env.S2_BASIN || (production ? undefined : LOCAL_S2_BASIN);
	if (!endpoint) throw new Error("S2_BASIN_ENDPOINT is not configured");
	if (!basin) throw new Error("S2_BASIN is not configured");
	if (!/^[a-z0-9][a-z0-9-]{6,46}[a-z0-9]$/.test(basin)) {
		throw new Error(
			"S2_BASIN must be 8–48 lowercase letters, numbers, or hyphens, with no leading or trailing hyphen",
		);
	}
	return {
		endpoint: normalizeS2Endpoint(endpoint),
		basin,
		// Lite relies on the private network for access control and ignores bearer tokens.
		accessToken: env.S2_ACCESS_TOKEN || "ignored",
	};
}

export function normalizeS2Endpoint(endpoint: string) {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		throw new Error("S2_BASIN_ENDPOINT must be an absolute HTTP or HTTPS URL");
	}
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
		throw new Error("S2_BASIN_ENDPOINT must use HTTP or HTTPS without credentials, a query, or a fragment");
	}
	// The SDK treats an explicit '/' as the API path, overriding its '/v1' default.
	return url.pathname === "/" ? url.origin : url.toString().replace(/\/$/, "");
}
