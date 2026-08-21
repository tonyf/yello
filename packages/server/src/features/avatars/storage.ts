import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { getWebUrl } from "@server/infra/portless";

export const AVATAR_KEY_PREFIX = "avatars/";

export type AvatarPublicObject = { kind: "redirect"; url: string } | { kind: "blob"; blob: Blob } | null;

export interface AvatarStore {
	put(key: string, blob: Blob): Promise<void>;
	delete(key: string): Promise<void>;
	getPublicObject(key: string): Promise<AvatarPublicObject>;
}

class S3AvatarStore implements AvatarStore {
	private readonly client: Bun.S3Client;

	constructor() {
		this.client = new Bun.S3Client({
			accessKeyId: process.env.AVATAR_S3_ACCESS_KEY_ID,
			secretAccessKey: process.env.AVATAR_S3_SECRET_ACCESS_KEY,
			bucket: process.env.AVATAR_S3_BUCKET,
			endpoint: process.env.AVATAR_S3_ENDPOINT,
			region: process.env.AVATAR_S3_REGION,
			// Railway provides a base endpoint plus a separate bucket name. In Bun,
			// virtualHostedStyle=true expects the endpoint to already contain the
			// bucket host and ignores `bucket`, so the base-endpoint form uses false.
			virtualHostedStyle: process.env.AVATAR_S3_VIRTUAL_HOSTED_STYLE === "true",
		});
	}

	async put(key: string, blob: Blob) {
		await this.client.file(key).write(blob, { type: "image/webp" });
	}

	async delete(key: string) {
		await this.client.file(key).delete();
	}

	async getPublicObject(key: string): Promise<AvatarPublicObject> {
		return {
			kind: "redirect",
			url: this.client.file(key).presign({ method: "GET", expiresIn: 10 * 60 }),
		};
	}
}

class LocalAvatarStore implements AvatarStore {
	private readonly root = process.env.AVATAR_STORAGE_DIR ?? join(import.meta.dir, "../../../../../.data/avatars");

	private path(key: string) {
		const filename = key.slice(AVATAR_KEY_PREFIX.length);
		if (!key.startsWith(AVATAR_KEY_PREFIX) || !/^[0-9a-f-]+\.webp$/i.test(filename)) {
			throw new Error("Invalid avatar storage key");
		}
		return join(this.root, filename);
	}

	async put(key: string, blob: Blob) {
		await mkdir(this.root, { recursive: true });
		await Bun.write(this.path(key), blob);
	}

	async delete(key: string) {
		await Bun.file(this.path(key))
			.delete()
			.catch((error) => {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			});
	}

	async getPublicObject(key: string): Promise<AvatarPublicObject> {
		const file = Bun.file(this.path(key));
		if (!(await file.exists())) return null;
		return { kind: "blob", blob: file };
	}
}

let avatarStoreOverride: AvatarStore | null = null;
let defaultAvatarStore: AvatarStore | null = null;

function hasS3Configuration() {
	return Boolean(
		process.env.AVATAR_S3_ACCESS_KEY_ID &&
			process.env.AVATAR_S3_SECRET_ACCESS_KEY &&
			process.env.AVATAR_S3_BUCKET &&
			process.env.AVATAR_S3_ENDPOINT,
	);
}

export function getAvatarStore(): AvatarStore {
	if (avatarStoreOverride) return avatarStoreOverride;
	defaultAvatarStore ??= hasS3Configuration() ? new S3AvatarStore() : new LocalAvatarStore();
	return defaultAvatarStore;
}

export function setAvatarStoreForTests(store: AvatarStore | null) {
	avatarStoreOverride = store;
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
		const match = pathname.match(
			/^\/api\/media\/avatars\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp)$/i,
		);
		return match?.[1] ? `${AVATAR_KEY_PREFIX}${match[1]}` : null;
	} catch {
		return null;
	}
}
