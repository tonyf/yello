import * as Sentry from "@sentry/react";
import { expect, test, vi } from "vitest";

const captureState = vi.hoisted(() => ({ envelopes: [] as unknown[] }));

vi.mock("@sentry/react", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@sentry/react")>();

	return {
		...actual,
		init: (options: Parameters<typeof actual.init>[0]) =>
			actual.init({
				...options,
				dsn: "https://public@example.test/1",
				transport: () => ({
					send: async (envelope) => {
						captureState.envelopes.push(envelope);

						return { statusCode: 200 };
					},
					flush: async () => true,
				}),
			}),
	};
});

const markers = ["SYNTHETIC_OAUTH_STATE", "SYNTHETIC_OAUTH_SIGNATURE", "SYNTHETIC_PRIVATE_MESSAGE"];

const oauthQuery = `state=${markers[0]}&sig=${markers[1]}`;

async function capture(unsafe = false) {
	captureState.envelopes = [];

	if (unsafe) Sentry.init({ dataCollection: {}, tracesSampleRate: 1 });
	else await import("../instrument");

	const client = Sentry.getClient();

	if (!client) throw new Error("The browser SDK did not initialize");

	try {
		for (const url of [
			`/mcp/login?${oauthQuery}`,
			`/mcp/authorize?oauth_query=${encodeURIComponent(oauthQuery)}`,
			`/auth/sign-in?redirectTo=${encodeURIComponent(`/mcp/authorize?oauth_query=${encodeURIComponent(oauthQuery)}`)}`,
		]) {
			window.history.replaceState(null, "", url);
			Sentry.addBreadcrumb({ category: "navigation", message: markers[2], data: { to: window.location.href } });
			Sentry.captureException(new TypeError(markers[2]), { extra: { draft: markers[2] } });
			Sentry.startNewTrace(() =>
				Sentry.startSpan(
					{
						name: `GET ${window.location.href}`,
						op: "pageload",
						forceTransaction: true,
						attributes: { "url.full": window.location.href, "http.url": window.location.href },
					},
					() =>
						Sentry.startSpan(
							{
								name: `POST /api/mcp/owner/prepare?${oauthQuery}`,
								op: "http.client",
								attributes: {
									"url.query": oauthQuery,
									"http.target": `/prepare?${oauthQuery}`,
									"http.response.status_code": 400,
								},
							},
							() => {},
						),
				),
			);
		}

		expect(await Sentry.flush(2000)).toBe(true);

		return JSON.stringify(captureState.envelopes);
	} finally {
		await client.close(2000);
		Sentry.getCurrentScope().clear();
		Sentry.getIsolationScope().clear();
		window.history.replaceState(null, "", "/");
	}
}

test("the real browser SDK retains diagnostics without exporting signed continuations or content", async () => {
	const baseline = await capture(true);
	expect(baseline).toContain(markers[0]);
	expect(baseline).toContain(markers[1]);
	const safe = await capture();

	for (const marker of markers) expect(safe).not.toContain(marker);
	expect(safe).toContain('"type":"TypeError"');
	expect(safe).toContain('"frames":[');
	expect(safe).toContain('"type":"transaction"');
	expect(safe).toContain('"op":"http.client"');
	expect(safe).toContain('"http.response.status_code":400');
});
