import "dotenv/config";

import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import { user as userTable } from "@/db/schema";
import { requireAuth } from "@/lib/auth";

const app = new Hono()
	.use("*", requireAuth)
	/**
	 * GET / — List all users. Admin only.
	 * @returns {Promise<Response>} - A promise that resolves to a JSON response containing the list of users.
	 * @throws {Response} - 401 if the user is not an admin.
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
	 * @returns {Promise<Response>} - A promise that resolves to a JSON response containing the user's profile.
	 * @throws {Response} - 401 if the user is not authenticated.
	 */
	.get("/me", async (c) => {
		return c.json(c.get("user"));
	})
	/**
	 * GET /:id — Return a user by ID. Restricted to admins and the user themselves.
	 * @param {string} id - The ID of the user to retrieve.
	 * @returns {Promise<Response>} - A promise that resolves to a JSON response containing the user's profile.
	 * @throws {Response} - 401 if the user is not an admin or the target user is not the current user.
	 * @throws {Response} - 404 if the user is not found.
	 */
	.get("/:id", async (c) => {
		const user = c.get("user");
		if (user.role !== "admin" && user.id !== c.req.param("id")) {
			return c.json({ error: "Unauthorized" }, 401);
		}

		const [target] = await db
			.select()
			.from(userTable)
			.where(eq(userTable.id, c.req.param("id")));

		if (!target) {
			return c.json({ error: "User not found" }, 404);
		}
		return c.json(target);
	});

export default app;
