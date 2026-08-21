import { logger } from "@server/infra/logger";
import { normalizeAvatar } from "./image";
import { avatarKeyFromUrl, avatarUrlForKey, createAvatarKey, getAvatarStore } from "./storage";

export async function deleteManagedAvatar(image: string | null | undefined) {
	const key = avatarKeyFromUrl(image);
	if (!key) return;
	await getAvatarStore()
		.delete(key)
		.catch((error) => logger.warn("avatar cleanup failed", { key, error: String(error) }));
}

export async function replaceAvatar(input: {
	upload: Blob;
	previousImage: string | null;
	commit: (nextImage: string, previousImage: string | null) => Promise<boolean>;
}) {
	const blob = await normalizeAvatar(input.upload);
	const key = createAvatarKey();
	const store = getAvatarStore();
	await store.put(key, blob);
	const image = avatarUrlForKey(key);

	if (!(await input.commit(image, input.previousImage))) {
		await store.delete(key).catch(() => undefined);
		return null;
	}

	await deleteManagedAvatar(input.previousImage);
	return image;
}

export async function removeAvatar(input: {
	previousImage: string | null;
	commit: (previousImage: string | null) => Promise<boolean>;
}) {
	if (!(await input.commit(input.previousImage))) return false;
	await deleteManagedAvatar(input.previousImage);
	return true;
}
