import * as Sentry from "@sentry/bun";
import { sentry } from "@sentry/hono/bun";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import type { AppEnv } from "../../src/http/types";
import { logger } from "../../src/infra/logger";
import { correlateRequest, setRequestCorrelation } from "../../src/infra/telemetry";

const app = new Hono<AppEnv>();

app.use(sentry(app, { dsn: process.env.SENTRY_DSN, tracesSampleRate: 1, enableLogs: true, dataCollection: {} }));

app.use(requestId());

app.use(correlateRequest);

app.get("/api/agents/self", () => {
	// Stand in for the verified runtime supplied by setupAuth; no credentials are needed by this fixture.
	setRequestCorrelation({ runtime_agent_id: "telemetry-runtime" });
	throw new Error("correlation fixture failure");
});

app.onError((error, c) => {
	logger.error("correlation fixture failure", { error: error.message });

	return c.json({ error: "fixture_failure" }, 500);
});

app.get("/isolation/:id", async (c) => {
	setRequestCorrelation({ runtime_agent_id: `isolation-${c.req.param("id")}` });
	await Bun.sleep(c.req.param("id") === "0" ? 30 : 5);
	logger.info("isolated request");

	return c.text("ok");
});

app.get("/flush", async (c) => {
	await Sentry.flush(2000);

	return c.text("flushed");
});

const server = Bun.serve({ port: 0, fetch: app.fetch });

console.log(`http://127.0.0.1:${server.port}`);
