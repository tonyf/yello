import "dotenv/config";

import { sValidator } from "@hono/standard-validator";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import { user as userTable } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { validationHook } from "@/lib/validators";
import { UserIdParam } from "@/schemas/users";

const app = new Hono()
	.use("*", requireAuth)
	/**
	 * GET / — List all users. Admin only.
	 */
	.get("/", async (c) => {
		const user = c.get("user");
		if (user.role !== "admin") {
			return c.json({ error: "Unauthorized" }, 401);
		}

		const users = await db.select().from(userTable);
		return c.json(users);
	})
	/**
	 * GET /me — Return the authenticated user's profile.
	 */
	.get("/me", async (c) => {
		return c.json(c.get("user"));
	})
	/**
	 * GET /:id — Return a user by ID. Restricted to admins and the user themselves.
	 */
	.get("/:id", sValidator("param", UserIdParam, validationHook), async (c) => {
		const { id } = c.req.valid("param");
		const user = c.get("user");
		if (user.role !== "admin" && user.id !== id) {
			return c.json({ error: "Unauthorized" }, 401);
		}

		const [target] = await db.select().from(userTable).where(eq(userTable.id, id));

		if (!target) {
			return c.json({ error: "User not found" }, 404);
		}
		return c.json(target);
	});

export default app;
