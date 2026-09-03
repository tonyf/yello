import { createFileRoute, redirect } from "@tanstack/react-router";

export { ConnectionRequestCard } from "@/components/connections/connection-request-card";

// Requests now live at the top of the connections list, so the old page just forwards there.
export const Route = createFileRoute("/dashboard/connection-requests")({
	validateSearch: (search: Record<string, unknown>): { tab?: "incoming" | "outgoing" } =>
		search.tab === "incoming" || search.tab === "outgoing" ? { tab: search.tab } : {},
	beforeLoad: ({ search }) => {
		throw redirect({
			to: "/dashboard/connections",
			search: {
				modal: "requests",
				tab: search.tab === "outgoing" ? "outgoing" : "incoming",
			},
		});
	},
});
