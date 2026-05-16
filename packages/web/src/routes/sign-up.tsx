import { createFileRoute, redirect } from "@tanstack/react-router";
import { SignupForm } from "@/components/signup-form";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/sign-up")({
	beforeLoad: async () => {
		const session = await authClient.getSession();
		if (session.data) {
			throw redirect({ to: "/dashboard" });
		}
	},
	component: SignupPage,
});

function SignupPage() {
	const invite = new URLSearchParams(window.location.search).get("invite") ?? "";

	return (
		<div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<div className="w-full max-w-sm">
				<SignupForm inviteToken={invite} />
			</div>
		</div>
	);
}
