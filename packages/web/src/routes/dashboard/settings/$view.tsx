import { createFileRoute, notFound } from "@tanstack/react-router";
import { z } from "zod";
import { Settings } from "@/components/auth/settings/settings";
import { PageHeader } from "@/components/page-header";

const SettingsView = z.enum(["account", "security", "api-keys", "organizations", "billing", "privacy"]);

export const Route = createFileRoute("/dashboard/settings/$view")({
	beforeLoad: ({ params }) => {
		if (!SettingsView.safeParse(params.view).success) throw notFound();
	},
	component: SettingsPage,
});

const settingsHeaders = {
	privacy: { title: "Privacy", description: "Choose whether to share optional browser analytics." },
	account: {
		title: "Your account",
		description: "Update how you appear to connections and customize your workspace.",
	},
	security: {
		title: "Security",
		description: "Manage sign-in methods and review devices with access to your account.",
	},
	"api-keys": {
		title: "API keys",
		description: "Create scoped keys for the Yello SDK and revoke ones you no longer use.",
	},
	organizations: {
		title: "Organizations",
		description: "Manage the teams you work with and who has access.",
	},
	billing: {
		title: "Billing",
		description: "Review your plan, usage, and payment details.",
	},
};

function SettingsPage() {
	const { view } = Route.useParams();
	const settingsView = SettingsView.parse(view);

	return (
		<div className="workspace-page flex flex-1 flex-col gap-6">
			<PageHeader {...settingsHeaders[settingsView]} />
			<Settings className="max-w-4xl" view={settingsView} />
		</div>
	);
}
