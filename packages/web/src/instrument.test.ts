// @vitest-environment jsdom
import type { BrowserOptions } from "@sentry/react";
import { beforeAll, describe, expect, test, vi } from "vitest";

const init = vi.hoisted(() => vi.fn());

vi.mock("@sentry/react", () => ({ init }));

const token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";

let options: BrowserOptions;

beforeAll(async () => {
	await import("./instrument");
	options = init.mock.calls[0]?.[0] as BrowserOptions;
});

function scrubbed(url: string) {
	const breadcrumb = options.beforeBreadcrumb?.({ category: "fetch", data: { url } });

	return breadcrumb?.data?.url;
}

describe("Sentry token scrubbing", () => {
	test.each([
		[`https://yello.test/c/${token}`, "https://yello.test/c/[token]"],
		[
			`https://yello.test/auth/sign-up?redirectTo=%2Fc%2F${token}`,
			"https://yello.test/auth/sign-up?redirectTo=%2Fc%2F[token]",
		],
		[`https://yello.test/api/connect-links/${token}/accept`, "https://yello.test/api/connect-links/[token]/accept"],
		[`https://yello.test/api/connect-link-previews/${token}`, "https://yello.test/api/connect-link-previews/[token]"],
		["https://yello.test/sign-in-link#token=secret", "https://yello.test/sign-in-link"],
		["https://yello.test/api/connect-links/me", "https://yello.test/api/connect-links/me"],
	])("scrubs %s", (url, expected) => {
		expect(scrubbed(url)).toBe(expected);
	});

	test("skips tracing on pages whose URL carries a token", () => {
		window.history.replaceState(null, "", `/auth/sign-in?redirectTo=%2Fc%2F${token}`);
		expect(options.tracesSampler?.({} as never)).toBe(0);

		window.history.replaceState(null, "", "/dashboard");
		expect(options.tracesSampler?.({} as never)).toBe(1);
	});
});
