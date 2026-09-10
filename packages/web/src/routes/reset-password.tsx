import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ResetPasswordForm } from "@/components/reset-password-form";

type ResetPasswordSearch = {
	token?: string;
	error?: string;
};

export const Route = createFileRoute("/reset-password")({
	validateSearch: (search): ResetPasswordSearch => ({
		token: z.string().min(1).optional().catch(undefined).parse(search.token),
		error: z.string().min(1).optional().catch(undefined).parse(search.error),
	}),
	component: ResetPasswordPage,
});

function ResetPasswordPage() {
	const { token, error } = Route.useSearch();

	return (
		<div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<div className="w-full max-w-sm">
				<ResetPasswordForm token={token} invalid={Boolean(error)} />
			</div>
		</div>
	);
}
