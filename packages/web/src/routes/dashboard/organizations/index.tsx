import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/organizations/")({
	beforeLoad: () => {
		throw redirect({
			to: "/dashboard/settings/$view",
			params: { view: "organizations" },
			replace: true,
		});
	},
});
