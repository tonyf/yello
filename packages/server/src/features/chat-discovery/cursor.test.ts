import { expect, test } from "vitest";
import { decodeDiscoveryCursor, encodeDiscoveryCursor } from "./cursor";

function fixture() {
	return {
		version: 1 as const,
		profileId: crypto.randomUUID(),
		expiresAt: Date.now() + 60000,
		through: { createdAt: "2026-09-10T12:34:56.123999", id: crypto.randomUUID() },
		after: { createdAt: "2026-09-10T12:34:56.123456", id: crypto.randomUUID() },
	};
}

test("signed discovery cursors retain microseconds and bind the acting profile", () => {
	const input = fixture();
	const encoded = encodeDiscoveryCursor(input);

	expect(decodeDiscoveryCursor(encoded, input.profileId)).toEqual(input);
	expect(() => decodeDiscoveryCursor(encoded, crypto.randomUUID())).toThrow("invalid_discovery_cursor");
});

test("tampering with bounds, malformed framing, and expired cursors fail closed", () => {
	const input = fixture();
	const encoded = encodeDiscoveryCursor(input);
	const [, signature] = encoded.split(".");
	const modified = Buffer.from(JSON.stringify({ ...input, after: input.through })).toString("base64url");

	for (const value of [`${modified}.${signature}`, `${encoded}.extra`, "garbage", "a".repeat(4097)]) {
		expect(() => decodeDiscoveryCursor(value, input.profileId)).toThrow("invalid_discovery_cursor");
	}

	expect(() => decodeDiscoveryCursor(encoded, input.profileId, input.expiresAt)).toThrow("invalid_discovery_cursor");
});
