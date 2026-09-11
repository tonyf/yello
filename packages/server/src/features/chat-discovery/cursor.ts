import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DirectionalError } from "@server/features/chat/directional-store";
import { z } from "zod";

const Tuple = z.object({ createdAt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}$/), id: z.uuid() });

const Cursor = z.strictObject({
	version: z.literal(1),
	profileId: z.uuid(),
	through: Tuple,
	after: Tuple,
	expiresAt: z.number().int(),
});

export type DiscoveryCursor = z.infer<typeof Cursor>;

export type DiscoveryTuple = z.infer<typeof Tuple>;

const developmentKey = randomBytes(32);

function sign(value: string) {
	return createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? developmentKey)
		.update(`yello:chat-discovery:v1:${value}`)
		.digest();
}

export function encodeDiscoveryCursor(cursor: DiscoveryCursor) {
	const payload = Buffer.from(JSON.stringify(Cursor.parse(cursor))).toString("base64url");

	return `${payload}.${sign(payload).toString("base64url")}`;
}

export function decodeDiscoveryCursor(value: string, profileId: string, now = Date.now()): DiscoveryCursor {
	try {
		const [payload, signature, extra] = value.split(".");

		if (!payload || !signature || extra || value.length > 4096) throw new Error("invalid_cursor");
		const received = Buffer.from(signature, "base64url");
		const expected = sign(payload);

		if (received.length !== expected.length || !timingSafeEqual(received, expected))
			throw new Error("invalid_cursor");
		const parsed = Cursor.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));

		if (parsed.profileId !== profileId || parsed.expiresAt <= now) throw new Error("invalid_cursor");

		return parsed;
	} catch {
		throw new DirectionalError("invalid_discovery_cursor", 400);
	}
}
