import { auth } from "@/lib/auth";
import "dotenv/config";
import { Hono } from "hono";
import type { AuthType } from "@/lib/auth";

const app = new Hono<{ Bindings: AuthType }>().on(
	["POST", "GET"],
	"*",
	(c) => {
		return auth.handler(c.req.raw);
	},
);

export default app;
