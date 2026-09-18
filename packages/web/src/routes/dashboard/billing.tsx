import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/billing")({
	beforeLoad: ({ location }) => {
		throw redirect({
			to: "/dashboard/settings/$view",
			params: { view: "billing" },
			search: true,
			hash: location.hash,
			replace: true,
		});
	},
});
