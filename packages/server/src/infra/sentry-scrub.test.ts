import type { Event } from "@sentry/bun";
import { describe, expect, it } from "vitest";
import { scrubSentryEvent, scrubSentrySpan, scrubTokens } from "./sentry-scrub";

type QueryString = NonNullable<Event["request"]>["query_string"];

const token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";

describe("Sentry token scrubbing", () => {
	it.each([
		[`/api/connect-links/${token}/accept`, "/api/connect-links/[token]/accept"],
		[`/api/connect-link-previews/${token}`, "/api/connect-link-previews/[token]"],
		[`/api/auth/sign-up/email?callbackURL=%2Fc%2F${token}`, "/api/auth/sign-up/email?callbackURL=%2Fc%2F[token]"],
		[
			"/api/auth/magic-link/verify?token=secret&callbackURL=%2F",
			"/api/auth/magic-link/verify?token=[token]&callbackURL=%2F",
		],
		["/api/connect-links/me", "/api/connect-links/me"],
	])("scrubs %s", (url, expected) => {
		expect(scrubTokens(url)).toBe(expected);
	});

	it.each<[QueryString, QueryString]>([
		[`redirectTo=%2Fc%2F${token}`, "redirectTo=%2Fc%2F[token]"],
		[{ redirectTo: `/c/${token}` }, { redirectTo: "/c/[token]" }],
		[[["redirectTo", `/c/${token}`]], [["redirectTo", "/c/[token]"]]],
		[
			{ token: "secret", callbackURL: "/" },
			{ token: "[token]", callbackURL: "/" },
		],
		[[["token", "secret"]], [["token", "[token]"]]],
	])("scrubs a query string given as %j", (query_string, expected) => {
		expect(scrubSentryEvent({ request: { query_string } }).request?.query_string).toEqual(expected);
	});

	it("scrubs request, transaction, and span URLs", () => {
		const span = {
			description: `POST /api/connect-links/${token}/accept`,
			data: { "url.full": `https://yello.sh/api/connect-links/${token}/accept`, "http.status_code": 200 },
		} as unknown as Parameters<typeof scrubSentrySpan>[0];

		const event = scrubSentryEvent({
			request: { url: `https://yello.sh/api/connect-link-previews/${token}`, query_string: "token=secret" },
			transaction: `GET /api/connect-link-previews/${token}`,
			spans: [span],
		});

		expect(event.request).toEqual({
			url: "https://yello.sh/api/connect-link-previews/[token]",
			query_string: "token=[token]",
		});
		expect(event.transaction).toBe("GET /api/connect-link-previews/[token]");
		expect(scrubSentrySpan(span).data).toEqual({
			"url.full": "https://yello.sh/api/connect-links/[token]/accept",
			"http.status_code": 200,
		});
	});
});
