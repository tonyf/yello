import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/sign-out")({
	component: SignoutPage,
});

function SignoutPage() {
	const navigate = useNavigate();

	useEffect(() => {
		authClient.signOut().then(() => {
			navigate({ to: "/" });
		});
	}, [navigate]);

	return (
		<div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<div className="text-center">
				<div className="mx-auto mb-6 h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
				<p className="text-muted-foreground">Signing out&hellip;</p>
			</div>
		</div>
	);
}
