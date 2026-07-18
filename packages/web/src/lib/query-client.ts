import { QueryClient } from "@tanstack/react-query";

/**
 * The app-wide QueryClient. Module-scoped (rather than created inside the root
 * component) so route `beforeLoad`/`loader` functions — which run outside React —
 * can share the same cache the hooks use.
 */
export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			staleTime: 30_000,
			refetchOnWindowFocus: false,
		},
	},
});
