import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { AvatarValidationError } from "@server/features/avatars/image";
import { deleteManagedAvatar, removeAvatar, replaceAvatar } from "@server/features/avatars/service";
import type { AuthContext, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, sessionMiddleware } from "better-auth/api";
import { and, eq, isNull } from "drizzle-orm";
import * as z from "zod";

const uploadBody = z.object({ image: z.file() });

const deletedUserAvatars = new Map<string, Array<string | null>>();

function imageMatches(previousImage: string | null) {
	return previousImage === null ? isNull(schema.user.image) : eq(schema.user.image, previousImage);
}

function avatarError(cause: unknown): never {
	if (cause instanceof AvatarValidationError) {
		throw new APIError("BAD_REQUEST", { message: cause.message });
	}

	throw cause;
}

function requireHumanSession(context: AuthContext) {
	if ("agentSession" in context && context.agentSession) {
		throw new APIError("FORBIDDEN", { message: "Human account required" });
	}
}

export const avatarPlugin = () =>
	({
		id: "avatar",
		endpoints: {
			uploadAvatar: createAuthEndpoint(
				"/avatar/upload",
				{ method: "POST", body: uploadBody, use: [sessionMiddleware] },
				async (ctx) => {
					requireHumanSession(ctx.context);
					const userId = ctx.context.session.user.id;

					const [current] = await db
						.select({ image: schema.user.image })
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1);

					if (!current) throw new APIError("NOT_FOUND", { message: "User not found" });

					try {
						const image = await replaceAvatar({
							upload: ctx.body.image,
							previousImage: current.image,
							commit: async (nextImage, previousImage) => {
								const [updated] = await db
									.update(schema.user)
									.set({ image: nextImage, updatedAt: new Date() })
									.where(and(eq(schema.user.id, userId), imageMatches(previousImage)))
									.returning({ id: schema.user.id });

								return Boolean(updated);
							},
						});

						if (!image) throw new APIError("CONFLICT", { message: "Avatar changed; try again" });

						return ctx.json({ image });
					} catch (error) {
						return avatarError(error);
					}
				},
			),
			removeAvatar: createAuthEndpoint(
				"/avatar/remove",
				{ method: "POST", use: [sessionMiddleware] },
				async (ctx) => {
					requireHumanSession(ctx.context);
					const userId = ctx.context.session.user.id;

					const [current] = await db
						.select({ image: schema.user.image })
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1);

					if (!current) throw new APIError("NOT_FOUND", { message: "User not found" });

					if (!current.image) return ctx.json({ success: true });

					const removed = await removeAvatar({
						previousImage: current.image,
						commit: async (previousImage) => {
							const [updated] = await db
								.update(schema.user)
								.set({ image: null, updatedAt: new Date() })
								.where(and(eq(schema.user.id, userId), imageMatches(previousImage)))
								.returning({ id: schema.user.id });

							return Boolean(updated);
						},
					});

					if (!removed) throw new APIError("CONFLICT", { message: "Avatar changed; try again" });

					return ctx.json({ success: true });
				},
			),
		},
		hooks: {
			before: [
				{
					matcher: (ctx) =>
						(ctx.path === "/update-user" || ctx.path === "/sign-up/email") &&
						Object.hasOwn(ctx.body ?? {}, "image"),
					handler: createAuthMiddleware(async () => {
						throw new APIError("BAD_REQUEST", { message: "Use the avatar action to update profile images" });
					}),
				},
			],
		},
	}) satisfies BetterAuthPlugin;

export async function captureDeletedUserAvatars(user: { id: string; image?: string | null }) {
	const agents = await db
		.select({ image: schema.agentProfile.image })
		.from(schema.agentProfile)
		.where(eq(schema.agentProfile.userId, user.id));

	deletedUserAvatars.set(user.id, [user.image ?? null, ...agents.map((agent) => agent.image)]);
}

export async function cleanupDeletedUserAvatars(user: { id: string }) {
	const images = deletedUserAvatars.get(user.id) ?? [];
	deletedUserAvatars.delete(user.id);
	await Promise.all(images.map(deleteManagedAvatar));
}
