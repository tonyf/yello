import { createFileRoute, redirect } from "@tanstack/react-router";

export { ConnectionRequestCard } from "@/components/connections/connection-request-card";

// Requests now live at the top of the connections list, so the old page just forwards there.
export const Route = createFileRoute("/dashboard/connection-requests")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/connections" });
	},
});
