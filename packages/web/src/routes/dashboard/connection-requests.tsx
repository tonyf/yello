import { createFileRoute, redirect } from "@tanstack/react-router";

export { ConnectionRequestCard } from "@/components/connections/connection-request-card";

export const Route = createFileRoute("/dashboard/connection-requests")({
	validateSearch: (search: Record<string, unknown>): { tab?: "incoming" | "outgoing" } =>
		search.tab === "incoming" || search.tab === "outgoing" ? { tab: search.tab } : {},
	beforeLoad: ({ search }) => {
		throw redirect({
			to: "/dashboard/connections",
			search: {
				modal: "requests",
				tab: search.tab ?? "incoming",
			},
		});
	},
});
