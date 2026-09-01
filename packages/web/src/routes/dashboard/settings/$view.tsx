import { createFileRoute, notFound } from "@tanstack/react-router";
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
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
				<p className="text-sm text-muted-foreground">Manage your profile, security, and organizations.</p>
			</div>
			<Settings view={view as AppSettingsView} />
		</div>
	);
}
