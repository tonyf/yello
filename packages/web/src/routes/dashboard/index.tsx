import { createFileRoute, redirect } from "@tanstack/react-router";
import { sessionQueryOptions } from "@/lib/auth-client";
import { queryClient } from "@/lib/query-client";
import { isSetupComplete, loadSetupStatus, setupQueryKey } from "@/lib/setup";

export const Route = createFileRoute("/dashboard/")({
	beforeLoad: async () => {
		const session = await queryClient.fetchQuery(sessionQueryOptions);
		const viewerId = session.data?.user.id;

		/*
		 * Until setup is done, the dashboard opens on the checklist in Activity.
		 * An unreadable status falls back to Agents rather than blocking the page.
		 */
		const status = await queryClient
			.fetchQuery({ queryKey: setupQueryKey(viewerId), queryFn: ({ signal }) => loadSetupStatus(signal) })
			.catch(() => undefined);

		throw redirect({ to: status && !isSetupComplete(status) ? "/dashboard/activity" : "/dashboard/agents" });
	},
});
