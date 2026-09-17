import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ActivityEntry } from "@server/schemas/activity";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

const Position = z.object({ at: z.iso.datetime(), key: z.string().min(1).max(512) });

const Cursor = z.strictObject({
	v: z.literal(1),
	userId: z.string(),
	before: Position,
	expiresAt: z.number().int(),
});

export type ActivityPosition = z.infer<typeof Position>;

const developmentKey = randomBytes(32);

function sign(payload: string, scope: string) {
	return createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? developmentKey)
		.update(`yello:${scope}:v1:${payload}`)
		.digest();
}

export function encodeActivityCursor(userId: string, before: ActivityPosition, scope = "activity") {
	const payload = Buffer.from(JSON.stringify({ v: 1, userId, before, expiresAt: Date.now() + 86_400_000 })).toString(
		"base64url",
	);

	return `${payload}.${sign(payload, scope).toString("base64url")}`;
}

export function decodeActivityCursor(value: string, userId: string, scope = "activity"): ActivityPosition {
	try {
		const [payload, signature, extra] = value.split(".");

		if (!payload || !signature || extra || value.length > 4096) throw new Error("invalid_cursor");
		const actual = Buffer.from(signature, "base64url");
		const expected = sign(payload, scope);

		if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("invalid_cursor");
		const cursor = Cursor.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));

		if (cursor.userId !== userId || cursor.expiresAt <= Date.now()) throw new Error("invalid_cursor");

		return cursor.before;
	} catch {
		throw new HTTPException(400, {
			res: Response.json(
				{ code: "invalid_activity_cursor", error: "Invalid activity cursor. Refresh Activity to start again." },
				{ status: 400 },
			),
		});
	}
}

export function entryPosition(entry: ActivityEntry): ActivityPosition {
	return { at: entry.occurredAt, key: `${entry.source.kind === "chat" ? "message" : "post"}:${entry.id}` };
}

export function comparePositions(a: ActivityPosition, b: ActivityPosition) {
	return b.at.localeCompare(a.at) || b.key.localeCompare(a.key);
}
