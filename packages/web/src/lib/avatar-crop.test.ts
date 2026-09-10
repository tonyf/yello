// @vitest-environment jsdom

import { afterEach, describe, expect, test, vi } from "vitest";
import { AVATAR_OUTPUT_SIZE, cropImageToAvatar } from "./avatar-crop";

afterEach(() => vi.restoreAllMocks());

describe("cropImageToAvatar", () => {
	test("draws the selected source region into a smoothed 512px WebP", async () => {
		const blob = new Blob(["webp"], { type: "image/webp" });
		const drawImage = vi.fn();
		const context = { imageSmoothingEnabled: false, imageSmoothingQuality: "low", drawImage };

		const canvas = {
			width: 0,
			height: 0,
			getContext: vi.fn(() => context),
			toBlob: vi.fn((callback: BlobCallback) => callback(blob)),
		};

		vi.spyOn(document, "createElement").mockReturnValue(canvas as unknown as HTMLCanvasElement);
		const image = { naturalWidth: 2000, naturalHeight: 1000, width: 1000, height: 500 } as HTMLImageElement;

		await expect(cropImageToAvatar(image, { unit: "px", x: 50, y: 20, width: 200, height: 200 })).resolves.toBe(blob);
		expect(canvas).toMatchObject({ width: AVATAR_OUTPUT_SIZE, height: AVATAR_OUTPUT_SIZE });
		expect(context).toMatchObject({ imageSmoothingEnabled: true, imageSmoothingQuality: "high" });
		expect(drawImage).toHaveBeenCalledWith(image, 100, 40, 400, 400, 0, 0, AVATAR_OUTPUT_SIZE, AVATAR_OUTPUT_SIZE);
		expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/webp", 0.85);
	});
});
