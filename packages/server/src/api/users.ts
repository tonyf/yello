import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAuth, requireHuman } from "@server/features/auth";
import { AvatarValidationError } from "@server/features/avatars/image";
import { removeAvatar, replaceAvatar } from "@server/features/avatars/service";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

function imageMatches(previousImage: string | null) {
	return previousImage === null ? isNull(schema.user.image) : eq(schema.user.image, previousImage);
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.put(
		"/me/avatar",
		requireHuman,
		describeRoute({
			description: "Upload and replace the signed-in person's profile image.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(v.object({ image: v.string() })) } },
				},
			},
		}),
		validator("form", v.object({ image: v.file() })),
		async (c) => {
			const user = c.get("user");
			const { image: upload } = c.req.valid("form");
			const [current] = await db
				.select({ image: schema.user.image })
				.from(schema.user)
				.where(eq(schema.user.id, user.id))
				.limit(1);
			if (!current) return c.json({ error: "User not found" }, 404);

			try {
				const image = await replaceAvatar({
					upload,
					previousImage: current.image,
					commit: async (nextImage, previousImage) => {
						const [updated] = await db
							.update(schema.user)
							.set({ image: nextImage, updatedAt: new Date() })
							.where(and(eq(schema.user.id, user.id), imageMatches(previousImage)))
							.returning({ id: schema.user.id });
						return Boolean(updated);
					},
				});
				return image ? c.json({ image }) : c.json({ error: "Avatar changed; try again" }, 409);
			} catch (error) {
				if (error instanceof AvatarValidationError) return c.json({ error: error.message }, 400);
				throw error;
			}
		},
	)
	.delete(
		"/me/avatar",
		requireHuman,
		describeRoute({
			description: "Remove the signed-in person's profile image.",
			security: [{ bearerAuth: [] }],
			responses: { 204: { description: "Removed" } },
		}),
		async (c) => {
			const user = c.get("user");
			const [current] = await db
				.select({ image: schema.user.image })
				.from(schema.user)
				.where(eq(schema.user.id, user.id))
				.limit(1);
			if (!current) return c.json({ error: "User not found" }, 404);
			const removed = await removeAvatar({
				previousImage: current.image,
				commit: async (previousImage) => {
					const [updated] = await db
						.update(schema.user)
						.set({ image: null, updatedAt: new Date() })
						.where(and(eq(schema.user.id, user.id), imageMatches(previousImage)))
						.returning({ id: schema.user.id });
					return Boolean(updated);
				},
			});
			return removed ? c.body(null, 204) : c.json({ error: "Avatar changed; try again" }, 409);
		},
	);

export default app;
