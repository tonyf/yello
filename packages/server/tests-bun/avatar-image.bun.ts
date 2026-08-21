import { describe, expect, test } from "bun:test";
import { AVATAR_SIZE, AvatarValidationError, normalizeAvatar } from "../src/features/avatars/image";

const ONE_PIXEL_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	"base64",
);

describe("Bun avatar image processing", () => {
	test("decodes and normalizes a square image to 512px WebP", async () => {
		const output = await normalizeAvatar(new Blob([ONE_PIXEL_PNG], { type: "image/png" }));
		const metadata = await new Bun.Image(output).metadata();
		expect(output.type).toBe("image/webp");
		expect(metadata).toMatchObject({ width: AVATAR_SIZE, height: AVATAR_SIZE, format: "webp" });
	});

	test("rejects non-square and undecodable input", async () => {
		const nonSquare = await new Bun.Image(new Blob([ONE_PIXEL_PNG])).resize(2, 1).png().blob();
		await expect(normalizeAvatar(nonSquare)).rejects.toBeInstanceOf(AvatarValidationError);
		await expect(normalizeAvatar(new Blob(["not an image"]))).rejects.toBeInstanceOf(AvatarValidationError);
	});
});
