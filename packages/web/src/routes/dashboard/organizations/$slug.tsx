import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/organizations/$slug")({
	beforeLoad: ({ params }) => {
		throw redirect({
			to: "/dashboard/settings/organizations/$slug",
			params,
			replace: true,
		});
	},
});
