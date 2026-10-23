import type { BunOptions, Event } from "@sentry/bun";
import { z } from "zod";

type SpanJSON = Parameters<NonNullable<BunOptions["beforeSendSpan"]>>[0];

// Connect-link tokens ride in URL paths (and in redirect values that return to /c/), and magic-link
// tokens in the verify query string. Both are live credentials, so they never reach Sentry.
const connectLinkToken = /(\/c\/|%2Fc%2F|\/connect-links\/|\/connect-link-previews\/)[\w-]{43}/gi;

const queryToken = /((?:^|[?&])token=)[^&#\s]+/gi;

export function scrubTokens(value: string) {
	return value.replace(connectLinkToken, "$1[token]").replace(queryToken, "$1[token]");
}

export function scrubSentryEvent<T extends Event>(event: T) {
	if (event.request?.url) event.request.url = scrubTokens(event.request.url);

	// The Bun request integration records the raw query string; parsed query forms are not scrubbed.
	const query = z.string().safeParse(event.request?.query_string);

	if (event.request && query.success) event.request.query_string = scrubTokens(query.data);

	if (event.transaction) event.transaction = scrubTokens(event.transaction);

	for (const span of event.spans ?? []) scrubSentrySpan(span);

	return event;
}

export function scrubSentrySpan(span: SpanJSON) {
	if (span.description) span.description = scrubTokens(span.description);

	for (const [key, value] of Object.entries(span.data ?? {})) {
		const text = z.string().safeParse(value);

		if (text.success) span.data[key] = scrubTokens(text.data);
	}

	return span;
}
