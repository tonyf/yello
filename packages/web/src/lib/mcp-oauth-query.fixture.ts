import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { mcpOwnerReturnTo, preserveMcpOAuthQuery, readMcpOAuthQuery } from "./mcp-oauth-query";

/** Exercise the installed router, including entry parsing and SPA continuations. */
export function roundTripMcpOAuthQuery(query: string) {
	const results: string[] = [];

	for (const path of ["/mcp/authorize", "/mcp/login"]) {
		const root = createRootRoute();
		const routeTree = root.addChildren([createRoute({ getParentRoute: () => root, path: "$" })]);

		const router = createRouter({
			routeTree,
			history: createMemoryHistory({ initialEntries: [`${path}?${query}`] }),
			rewrite: { input: preserveMcpOAuthQuery },
		});

		const preserved = readMcpOAuthQuery(router.latestLocation.searchStr);
		results.push(preserved);
		const returnTo = mcpOwnerReturnTo(preserved);

		const navigate = (to: string) => {
			// The same build/commit/parse boundary used by SPA navigation, without a mounted React tree.
			const location = router.buildLocation({ to });
			router.history.replace(location.publicHref);

			return router.parseLocation(router.history.location);
		};

		for (const continuation of ["/auth/sign-in", "/legal/accept", "/onboarding"]) {
			const location = navigate(`${continuation}?redirectTo=${encodeURIComponent(returnTo)}`);
			const resumed = new URLSearchParams(location.searchStr).get("redirectTo");

			if (!resumed) throw new Error("Missing MCP owner continuation");

			results.push(readMcpOAuthQuery(navigate(resumed).searchStr));
		}
	}

	return results;
}
