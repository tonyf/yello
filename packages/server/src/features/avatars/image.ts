export const MAX_AVATAR_SOURCE_PIXELS = 4_194_304;

export const AVATAR_SIZE = 512;

const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp"]);

export class AvatarValidationError extends Error {}

export async function normalizeAvatar(upload: Blob): Promise<Blob> {
	let metadata: Awaited<ReturnType<Bun.Image["metadata"]>>;

	try {
		metadata = await new Bun.Image(upload, {
			autoOrient: true,
			maxPixels: MAX_AVATAR_SOURCE_PIXELS,
		}).metadata();
	} catch {
		throw new AvatarValidationError("Upload a valid JPEG, PNG, or WebP image");
	}

	if (!ACCEPTED_FORMATS.has(metadata.format)) {
		throw new AvatarValidationError("Upload a JPEG, PNG, or WebP image");
	}

	if (metadata.width !== metadata.height) {
		throw new AvatarValidationError("Avatar image must be square");
	}

	try {
		return await new Bun.Image(upload, {
			autoOrient: true,
			maxPixels: MAX_AVATAR_SOURCE_PIXELS,
		})
			.resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "fill" })
			.webp({ quality: 85 })
			.blob();
	} catch {
		throw new AvatarValidationError("Avatar image could not be processed");
	}
}
