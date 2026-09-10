import { avatarKey, avatarResponse } from "@server/features/avatars/storage";
import { Hono } from "hono";

const app = new Hono().get("/avatars/:filename", async (c) => {
	try {
		const key = avatarKey(c.req.param("filename"));

		if (!(await Bun.s3.exists(key))) return c.json({ error: "Avatar not found" }, 404);

		return avatarResponse(key);
	} catch {
		return c.json({ error: "Avatar not found" }, 404);
	}
});

export default app;
