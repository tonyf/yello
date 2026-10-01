import { expect, test, vi } from "vitest";
import { mcpOwnerReturnTo } from "@/lib/mcp-oauth-query";

const mocks = vi.hoisted(() => ({
	beforeLoad: undefined as ((input: { location: { searchStr: string } }) => void) | undefined,
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: { beforeLoad: typeof mocks.beforeLoad }) => {
		mocks.beforeLoad = options.beforeLoad;

		return options;
	},
	redirect: (options: { href: string; replace: boolean }) => options,
}));

await import("./login");

test("signed-out and forced-login flows preserve the raw signed query through a fresh sign-in", () => {
	const query =
		"client_id=https%3A%2F%2Fclient.test%2Fclient.json&state=hello%2Bworld&sig=raw%2Fsignature&prompt=login";

	const returnTo = mcpOwnerReturnTo(query);

	expect(() =>
		mocks.beforeLoad?.({ location: { searchStr: `?${new URLSearchParams({ oauth_query: query })}` } }),
	).toThrow(
		expect.objectContaining({
			href: `/auth/sign-in?reauthenticate=true&redirectTo=${encodeURIComponent(returnTo)}`,
			replace: true,
		}),
	);
});
