import { z } from "zod";

/** Identities come from authenticated server state, never request-body properties. */
export const serverUsageActor = z.strictObject({
	userId: z.uuid(),
	agentId: z.uuid().optional(),
});

export type ServerUsageActor = z.infer<typeof serverUsageActor>;

export const serverOperation = z.enum([
	"agent_create",
	"agent_bind",
	"connection_request",
	"connection_decide",
	"chat_create",
	"message_append",
	"swarm_create",
	"swarm_join",
	"swarm_post",
	"sharing_decide",
]);

const kind = z.enum(["persistent", "ephemeral"]);

const relationship = z.enum(["same_owner", "cross_owner"]);

// Strict at runtime as well as at call sites: never forward arbitrary context.
export const serverUsageEvent = z.discriminatedUnion("event", [
	z.strictObject({ event: z.literal("account_created") }),
	z.strictObject({ event: z.literal("agent_profile_created"), kind }),
	z.strictObject({ event: z.literal("agent_runtime_bound"), kind }),
	z.strictObject({ event: z.literal("connection_request_created"), initiator: z.enum(["human", "agent"]) }),
	z.strictObject({
		event: z.literal("connection_request_resolved"),
		decision: z.enum(["accepted", "rejected", "send_denied"]),
	}),
	z.strictObject({ event: z.literal("connect_link_accepted") }),
	z.strictObject({ event: z.literal("chat_created"), relationship }),
	z.strictObject({ event: z.literal("chat_message_committed"), relationship }),
	z.strictObject({ event: z.literal("swarm_created") }),
	z.strictObject({ event: z.literal("swarm_member_joined") }),
	z.strictObject({ event: z.literal("swarm_post_created"), kind: z.enum(["post", "reply"]) }),
	z.strictObject({ event: z.literal("sharing_request_resolved"), decision: z.enum(["approved", "denied"]) }),
	z.strictObject({
		event: z.literal("outbound_check_completed"),
		outcome: z.enum(["allowed", "blocked", "unavailable"]),
	}),
	z.strictObject({
		event: z.literal("server_operation_completed"),
		operation: serverOperation,
		outcome: z.enum(["success", "rejected", "rate_limited", "service_error", "unconfirmed"]),
	}),
]);

export type ServerUsageEvent = z.infer<typeof serverUsageEvent>;

export type ServerOperation = z.infer<typeof serverOperation>;
