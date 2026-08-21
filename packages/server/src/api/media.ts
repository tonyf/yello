import { getAvatarStore } from "@server/features/avatars/storage";
import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import * as v from "valibot";

const filenameSchema = v.pipe(
	v.string(),
	v.regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/i),
);

const app = new Hono().get(
	"/avatars/:filename",
	describeRoute({
		description: "Resolve a public avatar image.",
		responses: {
			200: {
				description: "Image",
				content: { "image/webp": { schema: { type: "string", format: "binary" } } },
			},
			302: { description: "Temporary object-storage redirect" },
		},
	}),
	validator("param", v.object({ filename: filenameSchema })),
	async (c) => {
		const { filename } = c.req.valid("param");
		const object = await getAvatarStore().getPublicObject(`avatars/${filename}`);
		if (!object) return c.json({ error: "Avatar not found" }, 404);
		if (object.kind === "redirect") {
			c.header("Cache-Control", "public, max-age=300");
			return c.redirect(object.url, 302);
		}
		return new Response(object.blob, {
			headers: {
				"Cache-Control": "public, max-age=31536000, immutable",
				"Content-Type": "image/webp",
			},
		});
	},
);

export default app;
