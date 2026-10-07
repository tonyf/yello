import {
	captureException,
	flush,
	onUnhandledRejectionIntegration,
	requestDataIntegration,
	sentry,
} from "@sentry/hono/bun";
import { logger, serializeError } from "./logger";

type SentryOptions = Parameters<typeof sentry>[1];

type SentryEvent = Parameters<NonNullable<SentryOptions["beforeSend"]>>[0];

type TraceData = NonNullable<NonNullable<SentryEvent["contexts"]>["trace"]>["data"];

function removeTelemetryQueries(data: TraceData) {
	if (!data) return;
	delete data["url.full"];
	delete data["url.query"];
	delete data["http.query"];
	delete data["http.url"];
	delete data["http.target"];
}

function sanitizeTelemetryEvent(event: Pick<SentryEvent, "request" | "contexts" | "exception" | "extra">) {
	delete event.request;
	delete event.extra;
	removeTelemetryQueries(event.contexts?.trace?.data);

	for (const exception of event.exception?.values ?? []) exception.value = "Server exception";
}

/** Operational diagnostics must exclude outbound content and authentication data. */
export const serverSentryPrivacy = {
	dataCollection: {
		userInfo: false,
		cookies: false,
		httpHeaders: false,
		httpBodies: [],
		urlQueryParams: false,
		graphQL: { document: false, variables: false },
		genAI: { inputs: false, outputs: false },
		databaseQueryData: false,
		stackFrameVariables: false,
		frameContextLines: 0,
	},
	// RequestData otherwise copies the original URL, including OAuth query secrets.
	integrations: [
		requestDataIntegration({ include: { url: false } }),
		onUnhandledRejectionIntegration({ mode: "none" }),
		{
			// Replace the SDK handler: both its first and repeated fatal paths print raw errors.
			name: "OnUncaughtException",
			setup() {
				let exiting = false;
				process.on("uncaughtException", (error) => {
					logger.error("fatal server exception", serializeError(error));
					captureException(error, { level: "fatal" });

					if (exiting) return;
					exiting = true;
					setTimeout(() => process.exit(1), 2000);
					void flush(2000).finally(() => process.exit(1));
				});
			},
		},
	],
	// Bun's trace context also retains URL attributes independently of RequestData.
	// Library exception messages and breadcrumbs can quote SQL parameters or parser input.
	beforeBreadcrumb: () => null,
	beforeSend: (event) => {
		sanitizeTelemetryEvent(event);

		return event;
	},
	beforeSendTransaction: (event) => {
		sanitizeTelemetryEvent(event);

		for (const span of event.spans ?? []) removeTelemetryQueries(span.data);

		return event;
	},
	beforeSendSpan: (span) => {
		removeTelemetryQueries(span.data);

		return span;
	},
} satisfies Pick<
	SentryOptions,
	"dataCollection" | "integrations" | "beforeBreadcrumb" | "beforeSend" | "beforeSendTransaction" | "beforeSendSpan"
>;
