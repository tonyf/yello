import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/sign-out")({
	component: SignoutPage,
});

export function SignoutPage() {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [errorMessage, setErrorMessage] = useState<string | null>(null);

	const performSignOut = useCallback(async () => {
		setErrorMessage(null);
		try {
			const { error } = await authClient.signOut();
			if (error) {
				setErrorMessage(error.message ?? "Could not sign out. Check your connection and try again.");
				return;
			}
			queryClient.clear();
			await navigate({ to: "/" });
		} catch {
			setErrorMessage("Could not sign out. Check your connection and try again.");
		}
	}, [navigate, queryClient]);

	useEffect(() => {
		void performSignOut();
	}, [performSignOut]);

	return (
		<div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<div className="flex flex-col items-center gap-4 text-center">
				{errorMessage ? (
					<>
						<p className="text-sm text-destructive">{errorMessage}</p>
						<Button type="button" onClick={() => void performSignOut()}>
							Try again
						</Button>
					</>
				) : (
					<>
						<div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
						<p className="text-muted-foreground">Signing out&hellip;</p>
					</>
				)}
			</div>
		</div>
	);
}
