import * as schema from "@server/db/schema";
import type { AvatarStore } from "@server/features/avatars/storage";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	const human = createMiddleware(async (c, next) => {
		c.set("user", { id: "avatar-owner" });
		c.set("agent", null);
		await next();
	});
	return { requireAuth: human, requireHuman: human };
});
vi.mock("@server/features/avatars/image", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/avatars/image")>()),
	normalizeAvatar: vi.fn(async () => new Blob(["normalized"], { type: "image/webp" })),
}));

const users = (await import("@server/api/users")).default;
const { setAvatarStoreForTests } = await import("@server/features/avatars/storage");
const { db, pglite } = await testDbPromise;
const app = new Hono().route("/api/users", users);
const objects = new Map<string, Blob>();
let onPut: (() => Promise<void>) | null = null;

const store: AvatarStore = {
	async put(key, blob) {
		objects.set(key, blob);
		await onPut?.();
	},
	async delete(key) {
		objects.delete(key);
	},
	async getPublicObject(key) {
		const blob = objects.get(key);
		return blob ? { kind: "blob", blob } : null;
	},
};

function avatarRequest() {
	const form = new FormData();
	form.set("image", new File(["cropped"], "avatar.png", { type: "image/png" }));
	return app.request("/api/users/me/avatar", { method: "PUT", body: form });
}

beforeAll(async () => {
	process.env.WEB_URL = "http://localhost:3000";
	setAvatarStoreForTests(store);
	await db.insert(schema.user).values({
		id: "avatar-owner",
		name: "Avatar Owner",
		email: "avatar-owner@example.test",
		username: "avatar-owner",
	});
});

beforeEach(async () => {
	onPut = null;
	objects.clear();
	await db.update(schema.user).set({ image: null }).where(eq(schema.user.id, "avatar-owner"));
});

afterAll(async () => {
	setAvatarStoreForTests(null);
	await pglite.close();
});

describe("person avatar API", () => {
	test("uploads and removes the canonical user image", async () => {
		const upload = await avatarRequest();
		expect(upload.status).toBe(200);
		const { image } = (await upload.json()) as { image: string };
		expect(image).toMatch(/\/api\/media\/avatars\/[0-9a-f-]+\.webp$/);
		expect(objects.size).toBe(1);
		const [stored] = await db
			.select({ image: schema.user.image })
			.from(schema.user)
			.where(eq(schema.user.id, "avatar-owner"));
		expect(stored?.image).toBe(image);

		const remove = await app.request("/api/users/me/avatar", { method: "DELETE" });
		expect(remove.status).toBe(204);
		expect(objects.size).toBe(0);
	});

	test("cleans up the new object and returns 409 when a concurrent change wins", async () => {
		onPut = async () => {
			await db
				.update(schema.user)
				.set({ image: "https://example.test/concurrent.webp" })
				.where(eq(schema.user.id, "avatar-owner"));
		};
		const response = await avatarRequest();
		expect(response.status).toBe(409);
		expect(objects.size).toBe(0);
	});

	test("rejects a non-file multipart value", async () => {
		const form = new FormData();
		form.set("image", "not-a-file");
		expect((await app.request("/api/users/me/avatar", { method: "PUT", body: form })).status).toBe(400);
	});
});
