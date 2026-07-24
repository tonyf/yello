export function contactRequestDashboardPath(kind: "send-approval" | "incoming") {
	return kind === "send-approval" ? "/dashboard/requests?tab=outgoing" : "/dashboard/requests";
}
