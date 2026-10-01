import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { NotFoundPage } from "./components/not-found";
import { preserveMcpOAuthQuery } from "./lib/mcp-oauth-query";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
	const router = createTanStackRouter({
		routeTree,
		rewrite: { input: preserveMcpOAuthQuery },
		defaultNotFoundComponent: NotFoundPage,
		scrollRestoration: true,
		defaultPreload: "intent",
		defaultPreloadStaleTime: 0,
	});

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
