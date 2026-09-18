import { createFileRoute } from "@tanstack/react-router";
import { OrgSettingsPage } from "./-organization-settings-page";

export const Route = createFileRoute("/dashboard/settings/organizations/$slug")({
	component: OrgSettingsPage,
});
