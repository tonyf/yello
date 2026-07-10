import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { authClient } from "@/lib/auth-client";
import { PresenceProvider } from "@/lib/presence";

export const Route = createFileRoute("/dashboard")({
	beforeLoad: async () => {
		const session = await authClient.getSession();
		if (!session.data) {
			throw redirect({ to: "/sign-in" });
		}

		const username = (session.data.user as { username?: string | null }).username;
		if (!username) {
			throw redirect({ to: "/onboarding" });
		}

		return { session: session.data };
	},
	component: DashboardLayout,
});

function DashboardLayout() {
	return (
		<PresenceProvider>
			<SidebarProvider>
				<AppSidebar />
				<SidebarInset>
					<Outlet />
				</SidebarInset>
			</SidebarProvider>
		</PresenceProvider>
	);
}
