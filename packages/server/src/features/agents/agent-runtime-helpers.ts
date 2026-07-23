export function buildAuthRequestHeaders(initHeaders?: RequestInit["headers"], sourceHeaders?: Headers) {
	const headers = new Headers(initHeaders);
	const forwardedHost = sourceHeaders?.get("x-forwarded-host") ?? sourceHeaders?.get("host");
	const forwardedProto = sourceHeaders?.get("x-forwarded-proto") ?? "https";
	if (forwardedHost) {
		headers.set("host", forwardedHost);
		headers.set("x-forwarded-host", forwardedHost);
		headers.set("x-forwarded-proto", forwardedProto);
	}
	if (sourceHeaders?.get("origin")) headers.set("origin", sourceHeaders.get("origin") ?? "");
	if (sourceHeaders?.get("referer")) headers.set("referer", sourceHeaders.get("referer") ?? "");
	if (sourceHeaders?.get("cookie")) headers.set("cookie", sourceHeaders.get("cookie") ?? "");
	if (sourceHeaders?.get("authorization") && !headers.has("authorization")) {
		headers.set("authorization", sourceHeaders.get("authorization") ?? "");
	}

	return headers;
}

export function activeCapabilityNames(
	grants: Array<{ capability: string; expiresAt?: Date | string | null }>,
	now: Date = new Date(),
) {
	const nowMs = now.getTime();
	return grants
		.filter((grant) => {
			if (!grant.expiresAt) return true;
			const expiresAtMs =
				grant.expiresAt instanceof Date ? grant.expiresAt.getTime() : new Date(grant.expiresAt).getTime();
			return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs;
		})
		.map((grant) => grant.capability);
}

export function normalizeRuntimeUserCode(code: string) {
	const stripped = code.replaceAll(/[^A-Z0-9]/gi, "").toUpperCase();
	return stripped.length === 8 ? `${stripped.slice(0, 4)}-${stripped.slice(4)}` : code.toUpperCase();
}

export async function verifyRuntimeUserCode(code: string, expectedHash: string | null) {
	if (!expectedHash) return false;
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizeRuntimeUserCode(code)));
	return Buffer.from(digest).toString("base64url") === expectedHash;
}
