import { expect, test } from "bun:test";
import media from "../src/api/media";
import { replaceAvatar, removeAvatar } from "../src/features/avatars/service";
import { avatarKeyFromUrl, createAvatarKey, deleteAvatar, storeAvatar } from "../src/features/avatars/storage";

function upload() {
	return Bun.file(new URL("../../web/public/logo512.png", import.meta.url));
}

test("normalizes, stores, and serves an avatar with its bytes, content type, and cache policy", async () => {
	const image = await replaceAvatar({ upload: upload(), previousImage: null, commit: async () => true });
	expect(image).not.toBeNull();
	const key = avatarKeyFromUrl(image)!;

	try {
		const response = await media.request(`/avatars/${key.slice("avatars/".length)}`);
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/webp");
		expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
		const bytes = await response.arrayBuffer();
		expect(bytes).toEqual(await Bun.s3.file(key).arrayBuffer());
		const metadata = await new Bun.Image(bytes).metadata();
		expect(metadata.format).toBe("webp");
		expect(metadata.width).toBe(512);
		expect(metadata.height).toBe(512);
	} finally {
		await deleteAvatar(key);
	}

	expect((await media.request(`/avatars/${key.slice("avatars/".length)}`)).status).toBe(404);
});

test("replacement deletes the old object and removal deletes the new one", async () => {
	const previousImage = await replaceAvatar({ upload: upload(), previousImage: null, commit: async () => true });
	const image = await replaceAvatar({ upload: upload(), previousImage, commit: async () => true });
	expect(await Bun.s3.exists(avatarKeyFromUrl(previousImage)!)).toBe(false);
	expect(await Bun.s3.exists(avatarKeyFromUrl(image)!)).toBe(true);
	expect(await removeAvatar({ previousImage: image, commit: async () => true })).toBe(true);
	expect(await Bun.s3.exists(avatarKeyFromUrl(image)!)).toBe(false);
});

test("a concurrent update cleans up the losing upload and retains the existing avatar", async () => {
	const previousImage = await replaceAvatar({ upload: upload(), previousImage: null, commit: async () => true });
	let rejectedImage: string | null = null;

	try {
		expect(
			await replaceAvatar({
				upload: upload(),
				previousImage,
				commit: async (image) => {
					rejectedImage = image;

					return false;
				},
			}),
		).toBeNull();
		expect(await Bun.s3.exists(avatarKeyFromUrl(rejectedImage)!)).toBe(false);
		expect(await removeAvatar({ previousImage, commit: async () => false })).toBe(false);
		expect(await Bun.s3.exists(avatarKeyFromUrl(previousImage)!)).toBe(true);
	} finally {
		await deleteAvatar(avatarKeyFromUrl(previousImage)!);
	}
});

test("rejects invalid images before committing and returns 404 for missing or invalid filenames", async () => {
	let committed = false;
	await expect(
		replaceAvatar({
			upload: new Blob(["not an image"]),
			previousImage: null,
			commit: async () => {
				committed = true;

				return true;
			},
		}),
	).rejects.toThrow("Upload a valid JPEG, PNG, or WebP image");
	expect(committed).toBe(false);
	expect((await media.request("/avatars/invalid.webp")).status).toBe(404);
	expect((await media.request(`/avatars/${createAvatarKey().slice("avatars/".length)}`)).status).toBe(404);
});

test("storage preserves arbitrary binary bytes", async () => {
	const key = createAvatarKey();
	const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);

	try {
		await storeAvatar(key, new Blob([bytes]));
		expect(new Uint8Array(await Bun.s3.file(key).arrayBuffer())).toEqual(bytes);
	} finally {
		await deleteAvatar(key);
	}
});
