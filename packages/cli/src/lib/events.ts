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
	constraints: z.unknown().optional(),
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

	const current = grants.find(
		(grant) => grant.success && (grant.data.expires_at == null || Date.parse(grant.data.expires_at) > Date.now()),
	);

	if (current?.success && !z.strictObject({}).nullable().optional().safeParse(current.data.constraints).success)
		throw new CliError(
			"This event grant has constraints that event subscriptions cannot yet evaluate.",
			"event_authority_unavailable",
			403,
		);

	if (!current?.success)
		await runtime.auth.requestCapability({
			agentId: runtime.authAgentId,
			capabilities: ["events:subscribe"],
			reason: "Subscribe this persistent Yello agent to events its owner publishes",
		});
	runtime.assertCurrent();

	return runtime.api.subscribeEvents(parsed.data, onDispatch);
}
