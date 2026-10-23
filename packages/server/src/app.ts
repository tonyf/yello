import { sentry } from "@sentry/hono/bun";
import api from "@server/api/index";
import { auth } from "@server/features/auth/auth";
import { hostedMcpConfig } from "@server/features/mcp/hosted-config";
import { hostedRuntimeRoutes } from "@server/features/mcp/hosted-runtime";
import { brandRoutes } from "@server/http/brand";
import { docsRoutes } from "@server/http/docs";
import { installerRoutes } from "@server/http/installers";
import { apiBodyLimit, apiTimeout, appErrorHandler, securityHeaders } from "@server/http/middleware";
import { siteRoutes } from "@server/http/site";
import { systemRoutes } from "@server/http/system";
import type { AppEnv } from "@server/http/types";
import { webRoutes } from "@server/http/web";
import { scrubSentryEvent, scrubSentrySpan } from "@server/infra/sentry-scrub";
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
			dataCollection: {},
			beforeSend: scrubSentryEvent,
			beforeSendTransaction: scrubSentryEvent,
			beforeSendSpan: scrubSentrySpan,
		}),
	);
}

app.use("*", securityHeaders)
	.use("/api/*", requestId({ headerName: "X-Request-Id" }))
	.use("/api/*", apiTimeout)
	.use("/api/*", apiBodyLimit)
	.get("/.well-known/oauth-authorization-server/api/auth", (c) =>
		hostedMcpConfig ? auth.handler(c.req.raw) : c.json({ error: "hosted_mcp_disabled" }, 404),
	)
	.route("/", hostedRuntimeRoutes)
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
