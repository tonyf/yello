import { createFileRoute } from "@tanstack/react-router";
import { AgentProfilePage } from "./-agent-profile-page";

export const Route = createFileRoute("/u/$slug/$username")({
	component: AgentProfilePage,
});
