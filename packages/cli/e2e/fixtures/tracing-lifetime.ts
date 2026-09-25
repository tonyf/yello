import * as Sentry from "@sentry/bun";
import { z } from "zod";
import { withYelloTracing } from "../../src/lib/telemetry";

const transaction = z.object({
	contexts: z.object({ trace: z.object({ trace_id: z.string(), parent_span_id: z.string() }) }),
});

const traces = new Set<string>();

const parents = new Set<string>();

let exported = 0;

Sentry.init({
	dsn: "http://public@localhost/1",
	tracesSampleRate: 1,
	defaultIntegrations: [],
	transport: () => ({
		send: async (envelope) => {
			for (const [header, payload] of envelope[1]) {
				if (header.type !== "transaction") continue;
				const parsed = transaction.safeParse(payload);

				if (!parsed.success) continue;
				exported++;
				traces.add(parsed.data.contexts.trace.trace_id);
				parents.add(parsed.data.contexts.trace.parent_span_id);
			}

			return { statusCode: 200 };
		},
		flush: async () => true,
	}),
});

const transport: typeof fetch = Object.assign(async () => new Response("ok"), { preconnect: fetch.preconnect });

const traced = withYelloTracing(transport, "https://yello.example");

await Sentry.startSpan({ name: "connector" }, async (root) => {
	for (let i = 0; i < 1500; i++) await traced("https://yello.example/api");
	await Sentry.flush(2000);
	console.log(
		JSON.stringify({
			exported,
			descendants: Sentry.getSpanDescendants(root).length,
			sameTrace: traces.size === 1 && traces.has(root.spanContext().traceId),
			sameParent: parents.size === 1 && parents.has(root.spanContext().spanId),
		}),
	);
});

await Sentry.close();
