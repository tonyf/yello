import type { PixelCrop } from "react-image-crop";

export const AVATAR_OUTPUT_SIZE = 512;

export function cropImageToAvatar(image: HTMLImageElement, crop: PixelCrop): Promise<Blob> {
	const scaleX = image.naturalWidth / image.width;
	const scaleY = image.naturalHeight / image.height;
	const canvas = document.createElement("canvas");
	canvas.width = AVATAR_OUTPUT_SIZE;
	canvas.height = AVATAR_OUTPUT_SIZE;
	const context = canvas.getContext("2d");

	if (!context) throw new Error("Image editing is not supported in this browser");

	context.imageSmoothingEnabled = true;
	context.imageSmoothingQuality = "high";
	context.drawImage(
		image,
		crop.x * scaleX,
		crop.y * scaleY,
		crop.width * scaleX,
		crop.height * scaleY,
		0,
		0,
		AVATAR_OUTPUT_SIZE,
		AVATAR_OUTPUT_SIZE,
	);

	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error("Could not create the cropped image"))),
			"image/webp",
			0.85,
		);
	});
}
