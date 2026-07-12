import { auth } from "@/lib/auth";
import "dotenv/config";
import { Hono } from "hono";
import type { AuthType } from "@/lib/auth";
import { requireHumanSession } from "@/lib/human-session";

const app = new Hono<{ Variables: AuthType }>()
	// Better Auth exposes a native claim/approve/deny surface in addition to Yello's
	// scoped device-auth routes. Keep the same human-only policy on both surfaces.
	.use("/device", requireHumanSession)
	.use("/device/approve", requireHumanSession)
	.use("/device/deny", requireHumanSession)
	.on(["POST", "GET"], "*", (c) => auth.handler(c.req.raw));

export default app;
