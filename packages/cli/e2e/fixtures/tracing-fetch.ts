import * as Sentry from "@sentry/bun";
import { withYelloTracing } from "../../src/lib/telemetry";

Sentry.init({
	dsn: "http://public@localhost/1",
	tracesSampleRate: 1,
	defaultIntegrations: [],
	transport: () => ({ send: async () => ({ statusCode: 200 }), flush: async () => true }),
});

const observed: Array<{
	url: string;
	method: string;
	body: string;
	trace: string | null;
	baggage: string | null;
	authorization: string | null;
	redirect: RequestRedirect;
}> = [];

const transport: typeof fetch = Object.assign(
	async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		observed.push({
			url: request.url,
			method: request.method,
			body: await request.text(),
			trace: request.headers.get("sentry-trace"),
			baggage: request.headers.get("baggage"),
			authorization: request.headers.get("authorization"),
			redirect: request.redirect,
		});

		return new Response("ok");
	},
	{ preconnect: fetch.preconnect },
);

const traced = withYelloTracing(transport, "https://yello.example");

await Sentry.startSpan({ name: "fixture" }, async () => {
	await traced(
		new Request("https://yello.example/api/auth/agent/status", {
			method: "POST",
			headers: { authorization: "fixture-token" },
			body: "fixture-body",
		}),
	);
	await traced("https://yello.example.attacker.test/api");
	await traced("https://other.example/api");
});

await Sentry.close();

await traced("https://yello.example/api");

console.log(JSON.stringify(observed));
