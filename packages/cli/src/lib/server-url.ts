import { CliError } from "@/lib/json-output";

/** Agent credentials may only be sent to an explicit HTTP(S) origin. */
export function normalizeServerUrl(value: string): string {
	let url: URL;

	try {
		url = new URL(value);
	} catch {
		throw new CliError("YELLO_SERVER_URL must be a valid HTTP(S) origin.", "invalid_server_url");
	}

	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		(url.pathname !== "/" && url.pathname !== "")
	) {
		throw new CliError(
			"YELLO_SERVER_URL must be an HTTP(S) origin without credentials, a path, query, or fragment.",
			"invalid_server_url",
		);
	}

	return url.origin;
}
