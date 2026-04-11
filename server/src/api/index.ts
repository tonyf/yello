import { Hono } from "hono";
import "dotenv/config";
import type { AuthType } from "@/lib/auth";
import { setupAuth } from "@/lib/auth";
import auth from "./auth";
import billing from "./billing";
import datasets from "./datasets";
import jobs from "./jobs";
import models from "./models";
import projects from "./projects";
import secrets from "./secrets";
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
	.route("/users", users)
	.route("/projects", projects)
	.route("/jobs", jobs)
	.route("/datasets", datasets)
	.route("/models", models)
	.route("/secrets", secrets);

export default app;
