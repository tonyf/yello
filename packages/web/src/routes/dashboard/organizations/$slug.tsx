import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/organizations/$slug")({
	beforeLoad: ({ location, params }) => {
		throw redirect({
			to: "/dashboard/settings/organizations/$slug",
			params,
			hash: location.hash,
			replace: true,
		});
	},
});
