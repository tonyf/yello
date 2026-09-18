import { createFileRoute } from "@tanstack/react-router";
import { AgentDetailPage } from "./-agent-detail-page";

export const Route = createFileRoute("/dashboard/agents/$agentId")({
	component: AgentDetailPage,
});
