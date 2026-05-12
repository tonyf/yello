import { createFileRoute, redirect } from "@tanstack/react-router";
import { LoginForm } from "@/components/login-form";
import { authClient } from "@/lib/auth-client";

type SignInSearch = {
	redirect?: string;
};

function getSafeRedirect(redirectTo: unknown) {
	if (typeof redirectTo !== "string") {
		return undefined;
	}
	if (!redirectTo.startsWith("/") || redirectTo.startsWith("//")) {
		return undefined;
	}
	return redirectTo;
}

export const Route = createFileRoute("/sign-in")({
	validateSearch: (search: Record<string, unknown>): SignInSearch => ({
		redirect: getSafeRedirect(search.redirect),
	}),
	beforeLoad: async ({ search }) => {
		const session = await authClient.getSession();
		if (session.data) {
			throw redirect({ href: search.redirect ?? "/dashboard" });
		}
	},
	component: LoginPage,
});

function LoginPage() {
	const { redirect: redirectTo } = Route.useSearch();

	return (
		<div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<div className="w-full max-w-sm">
				<LoginForm redirectTo={redirectTo} />
			</div>
		</div>
	);
}
