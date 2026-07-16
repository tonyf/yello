import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/contact-requests")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/requests" });
	},
});
