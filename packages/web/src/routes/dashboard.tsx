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

		const { data: organizations } = await authClient.organization.list();
		if (!organizations || organizations.length === 0) {
			throw redirect({ to: "/onboarding" });
		}

		const { data: activeOrg } = await authClient.organization.getFullOrganization();
		if (!activeOrg) {
			await authClient.organization.setActive({
				organizationId: organizations[0].id,
			});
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
