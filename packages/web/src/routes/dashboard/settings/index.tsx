import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/settings/")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/settings/$view", params: { view: "account" }, replace: true });
	},
});
