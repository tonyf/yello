import { sentry } from "@sentry/hono/bun";
import api from "@server/api/index";
import { brandRoutes } from "@server/http/brand";
import { docsRoutes } from "@server/http/docs";
import { installerRoutes } from "@server/http/installers";
import { apiBodyLimit, apiTimeout, appErrorHandler, securityHeaders } from "@server/http/middleware";
import { siteRoutes } from "@server/http/site";
import { systemRoutes } from "@server/http/system";
import type { AppEnv } from "@server/http/types";
import { webRoutes } from "@server/http/web";
import { correlateRequest } from "@server/infra/telemetry";
import { Hono } from "hono";
import { requestId } from "hono/request-id";

const app = new Hono<AppEnv>({ strict: false });

if (process.env.SENTRY_DSN) {
	app.use(
		sentry(app, {
			dsn: process.env.SENTRY_DSN,
			environment: process.env.NODE_ENV ?? "development",
			release: process.env.SENTRY_RELEASE ?? process.env.RAILWAY_GIT_COMMIT_SHA,
			tracesSampleRate: 1.0,
			enableLogs: true,
			dataCollection: {},
		}),
	);
}

app.use("*", securityHeaders)
	.use("/api/*", requestId({ headerName: "X-Request-Id" }))
	.use("/api/*", correlateRequest)
	.use("/api/*", apiTimeout)
	.use("/api/*", apiBodyLimit)
	.route("/", brandRoutes)
	.route("/", systemRoutes)
	.route("/", docsRoutes)
	.route("/api", api)
	.all("/api/*", (c) => c.json({ error: "Not found" }, 404))
	.route("/", installerRoutes)
	.route("/", siteRoutes)
	.route("/", webRoutes);

app.onError(appErrorHandler);

export { app };
