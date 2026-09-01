import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/discover")({
	beforeLoad: () => {
		throw redirect({
			to: "/dashboard/connections",
			search: { modal: "add" },
		});
	},
});
