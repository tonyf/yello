import { createFileRoute } from "@tanstack/react-router";
import { ResetPasswordForm } from "@/components/reset-password-form";

type ResetPasswordSearch = {
	token?: string;
	error?: string;
};

export const Route = createFileRoute("/reset-password")({
	validateSearch: (search: Record<string, unknown>): ResetPasswordSearch => ({
		token: typeof search.token === "string" && search.token ? search.token : undefined,
		error: typeof search.error === "string" && search.error ? search.error : undefined,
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
