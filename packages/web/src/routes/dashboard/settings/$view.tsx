import { createFileRoute, notFound } from "@tanstack/react-router";
import { PageHeader } from "@/components/page-header";
import { type AppSettingsView, Settings } from "@/components/auth/settings/settings";

const SETTINGS_VIEWS = new Set<AppSettingsView>(["account", "security", "organizations"]);

export const Route = createFileRoute("/dashboard/settings/$view")({
	beforeLoad: ({ params }) => {
		if (!SETTINGS_VIEWS.has(params.view as AppSettingsView)) throw notFound();
	},
	component: SettingsPage,
});

function SettingsPage() {
	const { view } = Route.useParams();
	return (
		<div className="workspace-page flex flex-1 flex-col gap-6">
			<PageHeader
				title={view === "security" ? "Security" : view === "organizations" ? "Organizations" : "Your account"}
				description={
					view === "security"
						? "Manage sign-in methods and review devices with access to your account."
						: view === "organizations"
							? "Manage the teams you work with and who has access."
							: "Update how you appear to connections and customize your workspace."
				}
			/>
			<Settings className="max-w-4xl" view={view as AppSettingsView} />
		</div>
	);
}
