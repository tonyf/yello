import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";

const MAC_BYTES = 16;

/*
 * Links outlive deploys, so their key derives from the auth secret under its own label. Production
 * refuses to start without BETTER_AUTH_SECRET (infra/env.ts); development falls back to a key that
 * lasts one process. Rotating the auth secret invalidates every shared link.
 */
const linkKey = process.env.BETTER_AUTH_SECRET
	? Buffer.from(hkdfSync("sha256", process.env.BETTER_AUTH_SECRET, "", "yello:connect-link:v1", 32))
	: randomBytes(32);

function mac(userId: string, version: number) {
	return createHmac("sha256", linkKey)
		.update(`yello:connect-link:v1:${userId}:${version}`)
		.digest()
		.subarray(0, MAC_BYTES);
}

/**
 * A connect link token is the owner's id followed by a MAC over the id and the link's current
 * version. Resetting the link bumps the version, which invalidates every earlier token.
 */
export function connectLinkToken(userId: string, version: number) {
	return Buffer.concat([Buffer.from(userId.replaceAll("-", ""), "hex"), mac(userId, version)]).toString("base64url");
}

/** Returns the owner's user id when the token matches their current link, otherwise null. */
export async function resolveConnectLinkToken(token: string) {
	const bytes = Buffer.from(token, "base64url");

	if (bytes.length !== 16 + MAC_BYTES) return null;
	const hex = bytes.subarray(0, 16).toString("hex");
	const userId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

	const [link] = await db
		.select({ version: schema.connectLink.version })
		.from(schema.connectLink)
		.where(eq(schema.connectLink.userId, userId))
		.limit(1);

	const expected = mac(userId, link?.version ?? 0);

	return timingSafeEqual(bytes.subarray(16), expected) ? userId : null;
}
