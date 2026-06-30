import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/organizations/$slug/")({
	beforeLoad: ({ params }) => {
		throw redirect({ to: "/u/$slug", params });
	},
});
