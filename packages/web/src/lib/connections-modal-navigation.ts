import type { ConnectionRequestsTab } from "@/components/connections/connection-requests-dialog";

export const connectionsModalNavigation = {
	close: () => ({ search: {}, replace: true }) as const,
	open: (modal: "add" | "requests") =>
		({
			search: modal === "requests" ? { modal, tab: "incoming" as const } : { modal },
			replace: true,
		}) as const,
	tab: (tab: ConnectionRequestsTab) => ({ search: { modal: "requests" as const, tab }, replace: true }) as const,
};
