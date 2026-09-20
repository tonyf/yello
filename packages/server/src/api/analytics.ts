import { sValidator } from "@hono/standard-validator";
import { captureConsentedEvent, getAnalyticsPreference, setAnalyticsPreference } from "@server/features/analytics";
import type { HumanAuthType } from "@server/features/auth/middleware";
import { productAnalyticsEvent } from "@server/protocol/analytics";
import { Hono } from "hono";
import { z } from "zod";

const choice = z.strictObject({
	userId: z.uuid(),
	choice: z.enum(["granted", "denied"]),
	version: z.string(),
	revision: z.uuid().nullable(),
});

const capture = z.strictObject({ userId: z.uuid(), revision: z.uuid(), data: productAnalyticsEvent });

export const analytics = new Hono<{ Variables: HumanAuthType }>()
	.use("*", async (c, next) => {
		c.header("Cache-Control", "no-store");

		if (!c.get("user") || c.get("agentSession")) return c.json({ error: "Human account required" }, 401);
		await next();
	})
	.get("/preference", sValidator("query", z.object({ userId: z.uuid() })), async (c) => {
		if (c.req.valid("query").userId !== c.get("user").id)
			return c.json({ error: "Your signed-in account changed. Reload this page." }, 409);

		return c.json(await getAnalyticsPreference(c.get("user").id));
	})
	.put("/preference", sValidator("json", choice), async (c) => {
		const input = c.req.valid("json");

		if (input.userId !== c.get("user").id)
			return c.json({ error: "Your signed-in account changed. Reload this page." }, 409);

		return c.json(await setAnalyticsPreference(c.get("user").id, input));
	})
	.post("/capture", sValidator("json", capture), async (c) => {
		const { userId, revision, data } = c.req.valid("json");

		if (userId !== c.get("user").id)
			return c.json({ error: "Your signed-in account changed. Reload this page." }, 409);

		return c.json({ captured: await captureConsentedEvent(c.get("user").id, revision, data) });
	});
