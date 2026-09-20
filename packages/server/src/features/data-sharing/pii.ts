import type { ConnectionPolicy } from "@server/schemas/connection-requests";
import type { ChatPolicy } from "@server/schemas/permissions";
import { InvalidPiiReport, readPiiReport, type PiiReport } from "@yellobook/privacy";
import { DEFAULT_PII_MODES, PII_CATEGORIES, type PiiCategory, type PiiMode } from "@yellobook/privacy/policy";
import { HTTPException } from "hono/http-exception";

/** Server validates client metadata and derives values from the original content. */
export async function requirePiiReport(content: string, report: PiiReport | undefined) {
	try {
		return await readPiiReport(content, report);
	} catch (error) {
		if (!(error instanceof InvalidPiiReport)) throw error;
		throw new HTTPException(400, {
			res: Response.json({ error: "invalid_pii_report", message: error.message }, { status: 400 }),
		});
	}
}

export function maskPiiValue(category: PiiCategory, value: string) {
	if (category === "email") {
		const at = value.indexOf("@");

		return at > 0 ? `${value.slice(0, 1)}***${value.slice(at)}` : maskTail(value, 0);
	}

	if (category === "api_key") return `${value.slice(0, 3)}***${value.slice(-2)}`;

	if (category === "url") {
		try {
			const url = new URL(value);

			return `${url.protocol}//${url.hostname}/***`;
		} catch {
			return maskAll(value);
		}
	}

	if (category === "person" || category === "address" || category === "date") return maskAll(value);

	return maskTail(value, 4);
}

export function normalizePiiValue(category: PiiCategory, value: string) {
	switch (category) {
		case "email":
			return value.trim().toLowerCase();
		case "phone": {
			const digits = value.replace(/\D/g, "");

			return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
		}

		case "ssn":
		case "credit_card":
		case "account_number":
			return value.replace(/\D/g, "");
		default:
			return value.trim();
	}
}

export async function hashPiiValue(category: PiiCategory, value: string) {
	const secret =
		process.env.CHAT_SHARE_HASH_SECRET ??
		process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK ??
		"yello-dev-chat-share-hash-secret";

	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);

	const signature = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(normalizePiiValue(category, value)),
	);

	return Buffer.from(signature).toString("hex");
}

function maskTail(value: string, visible: number) {
	return value.length <= visible ? "*".repeat(Math.max(value.length, 1)) : `***${value.slice(-visible)}`;
}

function maskAll(value: string) {
	return "*".repeat(Math.max(value.length, 1));
}

export function resolveCategoryModes(
	chatPolicy: ChatPolicy | null,
	connectionPolicy: ConnectionPolicy | null,
): Record<PiiCategory, PiiMode> {
	// SAFETY: Iterating every PII_CATEGORIES entry supplies each required key with a PiiMode.
	return Object.fromEntries(
		PII_CATEGORIES.map((category) => [
			category,
			chatPolicy?.pii?.[category] ??
				connectionPolicy?.rules?.communication?.pii?.modes?.[category] ??
				DEFAULT_PII_MODES[category],
		]),
	) as Record<PiiCategory, PiiMode>;
}
