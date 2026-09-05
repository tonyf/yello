import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { Wordmark } from "@/components/wordmark";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { sessionQueryOptions } from "@/lib/auth-client";
import { queryClient } from "@/lib/query-client";

export const Route = createFileRoute("/dashboard")({
	beforeLoad: async ({ location }) => {
		// revalidateIfStale: a stale (invalidated) entry must refetch, not be returned as-is.
		let session = await queryClient.ensureQueryData({ ...sessionQueryOptions, revalidateIfStale: true });
		if (!session.data) {
			// A cached signed-out result must not shadow a fresh sign-in: confirm
			// with the server before redirecting.
			session = await queryClient.fetchQuery({ ...sessionQueryOptions, staleTime: 0 });
		}
		if (!session.data) {
			throw redirect({ href: `/auth/redirect?redirectTo=${encodeURIComponent(location.href)}` });
		}

		const username = (session.data.user as { username?: string | null }).username;
		if (!username) {
			throw redirect({ to: "/onboarding" });
		}
	},
	component: DashboardLayout,
});

function DashboardLayout() {
	return (
		<SidebarProvider>
			<AppSidebar />
			<SidebarInset>
				<header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4 md:hidden">
					<SidebarTrigger className="-ml-2 size-11" />
					<Wordmark />
				</header>
				<Outlet />
			</SidebarInset>
		</SidebarProvider>
	);
}
