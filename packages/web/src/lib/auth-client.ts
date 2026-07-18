import { agentAuthClient } from "@better-auth/agent-auth/client";
import { apiKeyClient } from "@better-auth/api-key/client";
import { sentinelClient } from "@better-auth/infra/client";
import { queryOptions } from "@tanstack/react-query";
import { inferAdditionalFields, organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { useEffect, useState } from "react";
import { queryClient } from "@/lib/query-client";

export const authClient = createAuthClient({
	plugins: [
		inferAdditionalFields({
			user: {
				agentAuthId: {
					type: "string",
					required: false,
					input: false,
				},
				agentDescription: {
					type: "string",
					required: false,
					input: false,
				},
				agentInternalDescription: {
					type: "string",
					required: false,
					input: false,
				},
				username: {
					type: "string",
					required: true,
					input: true,
				},
				isPublic: {
					type: "boolean",
					required: false,
					input: false,
				},
			},
		}),
		agentAuthClient(),
		apiKeyClient(),
		organizationClient({ teams: { enabled: true } }),
		sentinelClient(),
	],
	baseURL: import.meta.env.VITE_SERVER_URL ?? "",
});

/**
 * Session as a TanStack Query, for route guards. `authClient.getSession()` makes a
 * network request on every call, and the dashboard layout's `beforeLoad` runs on
 * every tab navigation — uncached, that burned through Better Auth's per-IP auth
 * rate limit (YELLO-117). Sharing the app QueryClient means sign-out's existing
 * `queryClient.clear()` also drops the cached session; no bespoke invalidation.
 */
export const sessionQueryOptions = queryOptions({
	queryKey: ["auth", "session"],
	queryFn: () => authClient.getSession(),
	staleTime: 30_000,
});

/**
 * Every auth mutation (sign-in, sign-up, onboarding's username claim) must call this
 * so the guard never routes on a pre-mutation session. Sign-out paths call
 * `queryClient.clear()` instead, which also drops this query.
 *
 * This REMOVES the cache entry rather than invalidating it: the guard query has no
 * `useQuery` observer, so invalidation would only mark it stale — and the guard's
 * `ensureQueryData` returns stale entries without refetching by default, which would
 * recreate the onboarding redirect loop this exists to prevent.
 */
export function invalidateSessionQuery() {
	queryClient.removeQueries({ queryKey: sessionQueryOptions.queryKey });
	return Promise.resolve();
}

/**
 * This hook is a simple abstraction over the better-auth's useSession hook.
 * It adds an additional state to check if it's the first time checking for the session.
 * This is useful for example when you want to show a loading state until the session is checked.
 */
export const useSession = () => {
	const { data, isPending, error, refetch } = authClient.useSession();
	const [isInitialPending, setIsInitialPending] = useState(true);

	useEffect(() => {
		if (error || data || !isPending) {
			setIsInitialPending(false);
		}
	}, [data, error, isPending]);

	return {
		data,
		isInitialPending,
		isPending,
		error,
		refetch,
		isAuthenticated: !!data?.user,
	};
};

export type Session = typeof authClient.$Infer.Session;
export type User = typeof authClient.$Infer.Session.user;
