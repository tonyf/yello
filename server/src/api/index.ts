import { Hono } from "hono";
import "dotenv/config";
import type { AuthType } from "@/lib/auth";
import { setupAuth } from "@/lib/auth";
import auth from "./auth";
import billing from "./billing";
import users from "./users";
import webhook from "./webhook";

const app = new Hono<{ Variables: AuthType }>({
	strict: false,
})
	// Webhook must be mounted before setupAuth — Stripe needs the raw body
	.route("/billing/webhook", webhook)
	.use("*", setupAuth)
	.route("/auth", auth)
	.route("/billing", billing)
	.route("/users", users);

export default app;
