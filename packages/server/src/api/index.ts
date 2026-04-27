import { Hono } from "hono";
import "dotenv/config";
import type { AuthType } from "@/lib/auth";
import { setupAuth } from "@/lib/auth";
import auth from "./auth";
import chats from "./chats";
import enroll from "./enroll";
import friendRequests from "./friend-requests";
import users from "./users";

const app = new Hono<{ Variables: AuthType }>({
	strict: false,
})
	.use("*", setupAuth)
	.route("/auth", auth)
	.route("/users", users)
	.route("/friend-requests", friendRequests)
	.route("/chats", chats)
	.route("/enroll", enroll);

export default app;
