import type { SettingsView } from "@better-auth-ui/core";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { Settings } from "@/components/auth/settings/settings";

const SETTINGS_VIEWS = new Set<SettingsView>(["account", "security"]);

export const Route = createFileRoute("/dashboard/settings/$view")({
	beforeLoad: ({ params }) => {
		if (!SETTINGS_VIEWS.has(params.view as SettingsView)) throw notFound();
	},
	component: SettingsPage,
});

function SettingsPage() {
	const { view } = Route.useParams();
	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
				<p className="text-sm text-muted-foreground">Manage your profile, account, and security.</p>
			</div>
			<Settings view={view as SettingsView} />
		</div>
	);
}
