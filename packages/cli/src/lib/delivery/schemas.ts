import { DeliveryBatch } from "@yellobook/server/delivery-protocol";
import { z } from "zod";

export const Endpoint = z.discriminatedUnion("harness", [
	z.object({ harness: z.literal("codex"), threadId: z.string(), socketPath: z.string().nullable() }),
	z.object({ harness: z.literal("claude"), sessionId: z.string() }),
]);
export const Offer = z.object({
	offerId: z.string(),
	via: z.enum(["hook", "codex", "claude"]),
	at: z.number(),
	assignmentRevision: z.string(),
	endpointEpoch: z.number(),
	routeRevision: z.number(),
	bindingRevision: z.number().optional(),
	owner: z.string().optional(),
	connectionGeneration: z.string().optional(),
	event: z.enum(["UserPromptSubmit", "Stop", "SubagentStop"]).optional(),
	turnId: z.string().optional(),
	uncertain: z.boolean().optional(),
});
export const Failure = z.object({
	code: z.string(),
	message: z.string(),
	at: z.number(),
	subsystem: z.enum(["ingest", "push", "hook", "lifecycle"]),
	endpointEpoch: z.number(),
	chatId: z.string().optional(),
});
export const Transition = z.object({
	id: z.string(),
	kind: z.enum(["identity", "runtime", "endpoint", "preference"]),
	sourceRevision: z.string().nullable(),
	sourceReceiverId: z.string().nullable(),
	target: z.object({
		serverUrl: z.string(),
		identityId: z.string(),
		runtimeId: z.string(),
		handle: z.string(),
		preference: z.enum(["auto", "paused", "manual"]),
		endpoint: Endpoint.nullable(),
		replay: z.boolean(),
	}),
	startedAt: z.number(),
});
export const Batch = DeliveryBatch;
