import { createFileRoute } from "@tanstack/react-router";
import { AgentsPage } from "./-agents-page";

export const Route = createFileRoute("/dashboard/agents/")({
	component: AgentsPage,
});
