import { getWebUrl } from "@server/infra/portless";

export const AVATAR_KEY_PREFIX = "avatars/";

const AVATAR_FILENAME_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.webp";

const AVATAR_FILENAME_PATTERN = new RegExp(`^${AVATAR_FILENAME_SOURCE}$`, "i");

export function avatarKey(filename: string) {
	if (!AVATAR_FILENAME_PATTERN.test(filename)) throw new Error("Invalid avatar filename");

	return `${AVATAR_KEY_PREFIX}${filename}`;
}

export async function storeAvatar(key: string, blob: Blob) {
	await Bun.s3.write(key, blob, { type: "image/webp" });
}

export async function deleteAvatar(key: string) {
	await Bun.s3.delete(key);
}

export function avatarResponse(key: string) {
	return new Response(Bun.s3.file(key).stream(), {
		headers: {
			"Content-Type": "image/webp",
			"Cache-Control": "public, max-age=31536000, immutable",
		},
	});
}

export function createAvatarKey() {
	return `${AVATAR_KEY_PREFIX}${crypto.randomUUID()}.webp`;
}

export function avatarUrlForKey(key: string) {
	const filename = key.slice(AVATAR_KEY_PREFIX.length);

	return `${getWebUrl().replace(/\/$/, "")}/api/media/avatars/${filename}`;
}

export function avatarKeyFromUrl(value: string | null | undefined): string | null {
	if (!value) return null;

	try {
		const pathname = new URL(value, getWebUrl()).pathname;
		const match = pathname.match(new RegExp(`^/api/media/avatars/(${AVATAR_FILENAME_SOURCE})$`, "i"));

		return match?.[1] ? `${AVATAR_KEY_PREFIX}${match[1]}` : null;
	} catch {
		return null;
	}
}
