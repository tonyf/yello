import * as Sentry from "@sentry/bun";
import type { AppEnv } from "@server/http/types";
import type { MiddlewareHandler } from "hono";

export function setRequestCorrelation(attributes: { request_id?: string; runtime_agent_id?: string }): void {
	if (!Sentry.getClient() || Sentry.getClient()?.getOptions().enabled === false) return;

	// The Bun Sentry integration isolates this scope for each incoming request.
	const scope = Sentry.getIsolationScope();
	scope.setTags(attributes);
	scope.setAttributes(attributes);
	const span = Sentry.getActiveSpan();

	if (span) Sentry.getRootSpan(span).setAttributes(attributes);
}

export const correlateRequest: MiddlewareHandler<AppEnv> = async (c, next) => {
	setRequestCorrelation({ request_id: c.get("requestId") });
	await next();
};

export function logCorrelation() {
	const context = Sentry.getActiveSpan()?.spanContext();
	const tags = Sentry.getIsolationScope().getScopeData().tags;

	return {
		trace_id: context?.traceId,
		span_id: context?.spanId,
		request_id: tags.request_id,
		runtime_agent_id: tags.runtime_agent_id,
	};
}
