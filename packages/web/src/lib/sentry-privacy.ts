import type { init } from "@sentry/react";
import { z } from "zod";

type SentryOptions = NonNullable<Parameters<typeof init>[0]>;

type SentryEvent = Parameters<NonNullable<SentryOptions["beforeSend"]>>[0];

type TraceData = NonNullable<NonNullable<SentryEvent["contexts"]>["trace"]>["data"];

type SentryEnvelope = Parameters<NonNullable<ReturnType<typeof init>>["sendEnvelope"]>[0];

const samplingTrace = z.looseObject({ transaction: z.string().optional() });

function removeTelemetryQueries(data: TraceData) {
	if (!data) return;
	delete data["url.full"];
	delete data["url.query"];
	delete data["http.query"];
	delete data["http.url"];
	delete data["http.target"];
	delete data.url;
	delete data["http.fragment"];
	delete data["url.fragment"];
}

function withoutQuery(value: string) {
	return value.split(/[?#]/, 1)[0];
}

function sanitizeTelemetryEvent(
	event: Pick<
		SentryEvent,
		"request" | "contexts" | "exception" | "extra" | "user" | "breadcrumbs" | "message" | "transaction"
	>,
) {
	delete event.request;
	delete event.extra;
	delete event.user;
	delete event.breadcrumbs;

	if (event.message) event.message = "Browser diagnostic";

	if (event.transaction) event.transaction = withoutQuery(event.transaction);
	removeTelemetryQueries(event.contexts?.trace?.data);

	for (const exception of event.exception?.values ?? []) {
		exception.value = "Browser exception";

		for (const frame of exception.stacktrace?.frames ?? []) {
			if (frame.filename) frame.filename = withoutQuery(frame.filename);

			if (frame.abs_path) frame.abs_path = withoutQuery(frame.abs_path);
		}
	}
}

/** Sampling headers retain the original span name independently of event hooks. */
export function sanitizeBrowserEnvelope(envelope: SentryEnvelope) {
	const trace = samplingTrace.safeParse(envelope[0].trace);

	if (!trace.success) {
		delete envelope[0].trace;

		return;
	}

	if (trace.data.transaction) trace.data.transaction = withoutQuery(trace.data.transaction);
	envelope[0].trace = trace.data;
}

/** Keep diagnostic classes and timings; exclude content and OAuth continuations. */
export const browserSentryPrivacy = {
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
	beforeBreadcrumb: () => null,
	beforeSend: (event) => {
		sanitizeTelemetryEvent(event);

		return event;
	},
	beforeSendTransaction: (event) => {
		sanitizeTelemetryEvent(event);

		for (const span of event.spans ?? []) {
			removeTelemetryQueries(span.data);

			if (span.description) span.description = withoutQuery(span.description);
		}

		return event;
	},
	beforeSendSpan: (span) => {
		removeTelemetryQueries(span.data);

		if (span.description) span.description = withoutQuery(span.description);

		return span;
	},
} satisfies Pick<
	SentryOptions,
	"dataCollection" | "beforeBreadcrumb" | "beforeSend" | "beforeSendTransaction" | "beforeSendSpan"
>;
