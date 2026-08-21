import api from "@server/api/index";
import { apiBodyLimit, apiRequestLog, apiTimeout, appErrorHandler, securityHeaders } from "@server/http/middleware";
import { systemRoutes } from "@server/http/system";
import type { AppEnv } from "@server/http/types";
import { webRoutes } from "@server/http/web";
import { Hono } from "hono";
import { requestId } from "hono/request-id";

const app = new Hono<AppEnv>({ strict: false })
	.use("*", securityHeaders)
	.use("/api/*", requestId({ headerName: "X-Request-Id" }))
	.use("/api/*", apiRequestLog)
	.use("/api/*", apiTimeout)
	.use("/api/*", apiBodyLimit)
	.route("/", systemRoutes)
	.route("/api", api)
	.all("/api/*", (c) => c.json({ error: "Not found" }, 404))
	.route("/", webRoutes);

app.onError(appErrorHandler);

export { app };
