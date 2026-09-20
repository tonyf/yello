import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AnalyticsConsentPrompt } from "@/components/analytics-consent";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Wordmark } from "@/components/wordmark";
import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";

export const Route = createFileRoute("/dashboard")({
	beforeLoad: async ({ location }) => {
		await requireOnboardedSession(location.href);
	},
	component: DashboardLayout,
});

function DashboardLayout() {
	return (
		<SidebarProvider>
			<AppSidebar />
			<SidebarInset className="min-w-0">
				<header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4 md:hidden">
					<SidebarTrigger className="-ml-2 size-11" />
					<Wordmark />
				</header>
				<AnalyticsConsentPrompt />
				<Outlet />
			</SidebarInset>
		</SidebarProvider>
	);
}
