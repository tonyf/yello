import { agentAuthClient } from "@better-auth/agent-auth/client";
import { apiKeyClient } from "@better-auth/api-key/client";
import { sentinelClient } from "@better-auth/infra/client";
import { inferAdditionalFields, organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { useEffect, useState } from "react";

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
