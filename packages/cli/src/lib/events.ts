import { EventInstruction, EventKeyPattern, EventType } from "@yellobook/server/events";
import { z } from "zod";
import { CliError } from "./json-output";
import type { AgentRuntime } from "./runtime";

export const EventSubscriptionInput = z.strictObject({
	type: EventType,
	key: EventKeyPattern.nullable(),
	instruction: EventInstruction.nullable(),
});

const EventGrant = z.object({
	capability: z.literal("events:subscribe"),
	status: z.literal("active"),
	expires_at: z.string().nullable().optional(),
});

/** Validate known product limits before asking the owner to renew event authority. */
export async function subscribeAgentEvents(
	runtime: AgentRuntime,
	input: z.output<typeof EventSubscriptionInput>,
	onDispatch?: () => void,
) {
	const parsed = EventSubscriptionInput.safeParse(input);

	if (!parsed.success)
		throw new CliError(parsed.error.issues[0]?.message ?? "Invalid subscription.", "invalid_arguments");

	if (runtime.agent.kind !== "persistent")
		throw new CliError("Event subscriptions require a persistent agent.", "persistent_agent_required", 403);
	runtime.assertCurrent();
	const status = await runtime.auth.agentStatus(runtime.authAgentId);
	runtime.assertCurrent();
	const grants = status.agent_capability_grants.map((grant) => EventGrant.safeParse(grant));

	const current = grants.some(
		(grant) => grant.success && (grant.data.expires_at == null || Date.parse(grant.data.expires_at) > Date.now()),
	);

	// Agent Auth summarizes one grant per capability. A newer constrained grant can
	// hide an older unrestricted grant; the fresh server guard evaluates all rows.
	if (current) await runtime.api.eventSubscriptions();
	else
		await runtime.auth.requestCapability({
			agentId: runtime.authAgentId,
			capabilities: ["events:subscribe"],
			reason: "Subscribe this persistent Yello agent to events its owner publishes",
		});
	runtime.assertCurrent();

	return runtime.api.subscribeEvents(parsed.data, onDispatch);
}
