import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/sign-up")({
	beforeLoad: () => {
		throw redirect({ href: "/auth/sign-up", replace: true });
	},
});
