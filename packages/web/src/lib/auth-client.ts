import { agentAuthClient } from "@better-auth/agent-auth/client";
import { sentinelClient } from "@better-auth/infra/client";
import { queryOptions } from "@tanstack/react-query";
import {
	deviceAuthorizationClient,
	magicLinkClient,
	organizationClient,
	usernameClient,
} from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { useState } from "react";
import { avatarClient } from "@/lib/auth/avatar-client";
import { queryClient } from "@/lib/query-client";

export const authClient = createAuthClient({
	plugins: [
		avatarClient(),
		usernameClient(),
		agentAuthClient(),
		deviceAuthorizationClient(),
		magicLinkClient(),
		organizationClient({ teams: { enabled: true } }),
		sentinelClient(),
	],
	baseURL: import.meta.env.VITE_SERVER_URL ?? "",
	fetchOptions: {
		onResponse: async ({ request, response }) => {
			if (!response.ok) return;

			const path = new URL(request.url, window.location.origin).pathname;
			let sessionEnded = path.endsWith("/sign-out") || path.endsWith("/revoke-sessions");

			if (path.endsWith("/revoke-session")) {
				// SAFETY: A successful revoke-session response requires a string token;
				// Better Fetch serialized that validated request body as JSON.
				const { token } = JSON.parse(request.body) as { token: string };
				sessionEnded = token === authClient.$store.atoms.session.get().data?.session.token;
			}

			if (path.endsWith("/delete-user")) {
				// Requesting the verification email does not delete the account yet.
				const result: { message?: string } = await response.clone().json();
				sessionEnded = result.message === "User deleted";
			}

			if (sessionEnded) clearSignedOutSession();
		},
	},
});

function clearSignedOutSession(): void {
	// Better Auth refetches asynchronously after session mutations. Clear a
	// known-invalid session before success callbacks can navigate or capture events.
	const session = authClient.$store.atoms.session;
	session.set({ ...session.get(), data: null, error: null, isPending: false });
}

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

	if (isInitialPending && (error || data || !isPending)) setIsInitialPending(false);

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
