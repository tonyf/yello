import { describe, expect, test } from "vitest";
import { AVATAR_KEY_PREFIX, avatarKey, avatarKeyFromUrl, avatarUrlForKey, createAvatarKey } from "./storage";

const FILENAME = "3b3f5e22-e7dd-4f8a-b6e8-250f8497ba10.webp";

describe("avatar storage keys", () => {
	test("round-trips managed avatar URLs", () => {
		const key = avatarKey(FILENAME);
		expect(key).toBe(`${AVATAR_KEY_PREFIX}${FILENAME}`);
		expect(avatarKeyFromUrl(avatarUrlForKey(key))).toBe(key);
	});

	test("rejects paths outside the managed avatar namespace", () => {
		expect(() => avatarKey("../secret.webp")).toThrow("Invalid avatar filename");
		expect(avatarKeyFromUrl("https://example.com/avatar.webp")).toBeNull();
		expect(avatarKeyFromUrl("/api/media/avatars/not-a-uuid.webp")).toBeNull();
	});

	test("creates unique WebP keys", () => {
		const first = createAvatarKey();
		const second = createAvatarKey();
		expect(first).not.toBe(second);
		expect(() => avatarKey(first.slice(AVATAR_KEY_PREFIX.length))).not.toThrow();
	});
});
