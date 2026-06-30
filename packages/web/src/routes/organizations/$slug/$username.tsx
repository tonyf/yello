import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/organizations/$slug/$username")({
	beforeLoad: ({ params }) => {
		throw redirect({ to: "/u/$slug/$username", params });
	},
});
