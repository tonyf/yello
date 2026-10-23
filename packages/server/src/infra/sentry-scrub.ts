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

	// Sentry's query_string is a raw string, a record, or key/value pairs; every form can hold a token.
	const query = z
		.string()
		.transform(scrubTokens)
		.or(
			z
				.array(z.tuple([z.string(), z.string()]))
				.transform((pairs) =>
					pairs.map(([key, value]): [string, string] => [key, key === "token" ? "[token]" : scrubTokens(value)]),
				),
		)
		.or(
			z
				.record(z.string(), z.string())
				.transform((record) =>
					Object.fromEntries(
						Object.entries(record).map(([key, value]) => [key, key === "token" ? "[token]" : scrubTokens(value)]),
					),
				),
		)
		.safeParse(event.request?.query_string);

	if (event.request && query.success) event.request.query_string = query.data;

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
