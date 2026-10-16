import type { AnyRouter } from "@tanstack/react-router";
import { expect, test, vi } from "vitest";
import { mcpOwnerReturnTo, readMcpOAuthQuery } from "./lib/mcp-oauth-query";

const startup = vi.hoisted(() => ({ router: undefined as AnyRouter | undefined, render: vi.fn() }));

vi.mock("./instrument", () => ({}));

vi.mock("@sentry/react", () => ({
	addIntegration: vi.fn(),
	tanstackRouterBrowserTracingIntegration: (router: AnyRouter) => {
		startup.router = router;

		return {};
	},
	reactErrorHandler: () => vi.fn(),
}));

vi.mock("react-dom/client", () => ({ default: { createRoot: () => ({ render: startup.render }) } }));

vi.mock("./routeTree.gen", async () => {
	const { createRootRoute, createRoute } = await import("@tanstack/react-router");
	const root = createRootRoute();

	return { routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "$" })]) };
});

test("the browser entry preserves a provider query through sign-in and consent navigation", async () => {
	const query =
		"client_id=https%3A%2F%2Fclient.test%2Fclient.json&ba_param=client_id&ba_param=state&state=00123&scope=profile%3Aread+offline_access&sig=a%2Fb%3D";

	window.history.replaceState(null, "", `/mcp/login?${query}`);
	document.body.innerHTML = '<div id="app"></div>';
	await import("./main");
	const router = startup.router;

	if (!router) throw new Error("The browser entry did not initialize its router");
	expect(startup.render).toHaveBeenCalledOnce();
	expect(readMcpOAuthQuery(router.latestLocation.searchStr)).toBe(query);

	await router.load();
	const returnTo = mcpOwnerReturnTo(readMcpOAuthQuery(router.latestLocation.searchStr));
	await router.navigate({ to: `/auth/sign-in?redirectTo=${encodeURIComponent(returnTo)}` });
	const resumed = new URLSearchParams(router.latestLocation.searchStr).get("redirectTo");
	expect(resumed).toBe(returnTo);

	if (!resumed) throw new Error("Sign-in lost the consent continuation");
	await router.navigate({ to: resumed });
	expect(readMcpOAuthQuery(router.latestLocation.searchStr)).toBe(query);
	router.history.destroy();
});
