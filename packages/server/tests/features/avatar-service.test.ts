import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@server/features/avatars/image", () => ({
	normalizeAvatar: vi.fn(async () => new Blob(["normalized"], { type: "image/webp" })),
}));

const { deleteManagedAvatar, replaceAvatar } = await import("@server/features/avatars/service");
const { avatarKeyFromUrl, setAvatarStoreForTests } = await import("@server/features/avatars/storage");

const put = vi.fn(async () => undefined);
const remove = vi.fn(async () => undefined);

beforeEach(() => {
	put.mockClear();
	remove.mockClear();
	setAvatarStoreForTests({
		put,
		delete: remove,
		getPublicObject: vi.fn(async () => null),
	});
});

afterEach(() => setAvatarStoreForTests(null));

describe("avatar storage lifecycle", () => {
	test("commits a versioned object before deleting the previous managed image", async () => {
		const previous = "http://localhost:3000/api/media/avatars/0197c994-44b2-7000-8000-000000000001.webp";
		const commit = vi.fn(async () => true);
		const image = await replaceAvatar({ upload: new Blob(["source"]), previousImage: previous, commit });

		expect(image).toMatch(/\/api\/media\/avatars\/[0-9a-f-]+\.webp$/);
		expect(put).toHaveBeenCalledOnce();
		expect(commit).toHaveBeenCalledWith(image, previous);
		expect(remove).toHaveBeenCalledWith("avatars/0197c994-44b2-7000-8000-000000000001.webp");
	});

	test("deletes the newly written object when compare-and-swap loses", async () => {
		const image = await replaceAvatar({
			upload: new Blob(["source"]),
			previousImage: null,
			commit: async () => false,
		});

		expect(image).toBeNull();
		expect(remove).toHaveBeenCalledWith(put.mock.calls[0]?.[0]);
	});

	test("never deletes caller-controlled external URLs", async () => {
		await deleteManagedAvatar("https://images.example.test/avatar.webp");
		expect(remove).not.toHaveBeenCalled();
	});

	test("recognizes only opaque managed avatar paths", () => {
		expect(avatarKeyFromUrl("/api/media/avatars/0197c994-44b2-7000-8000-000000000001.webp")).toBe(
			"avatars/0197c994-44b2-7000-8000-000000000001.webp",
		);
		expect(avatarKeyFromUrl("/api/media/avatars/not-a-uuid.webp")).toBeNull();
	});
});
