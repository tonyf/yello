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

// MCP selectors are parsed before callbacks perform binding-aware actions.
export const ReadBatchInput = z.strictObject({
	receiverId: z.string().min(1),
	batchId: z.string().min(1),
	revision: z.string().min(1),
});
export const AcknowledgeBatchInput = ReadBatchInput.extend({ connectionGeneration: z.string().min(1).optional() });

// Malformed fields in an HTTP error body must not erase independently valid server facts.
export const DeliveryHttpError = z
	.object({
		error: z.string().optional().catch(undefined),
		message: z.string().optional().catch(undefined),
		chatId: z.string().optional().catch(undefined),
	})
	.catch({});

// Read-only status inspection uses the same event groups the hook installer will write.
export const HookConfiguration = z.looseObject({
	hooks: z
		.record(
			z.string(),
			z.array(
				z.looseObject({
					hooks: z.array(z.looseObject({ type: z.string().optional(), command: z.string().optional() })),
				}),
			),
		)
		.optional(),
});
export const HookLocations = z.object({
	codex: z.object({ configPath: z.string() }).optional(),
	claude: z.object({ configPath: z.string() }).optional(),
});

export const MessageHistory = z.object({ data: z.array(z.unknown()).catch([]) }).catch({ data: [] });
export const HistoryRecord = z.object({
	seqNum: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
	body: z.string(),
});
export const ReplyResult = z.object({ message: z.object({ clientMessageId: z.string() }), duplicate: z.boolean() });
export const ActionHttpError = z.looseObject({
	error: z.string().optional().catch(undefined),
	message: z.string().optional().catch(undefined),
});
export const NativeHookInput = z.object({
	hook_event_name: z.enum(["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "Stop"]),
	session_id: z.string(),
	agent_id: z.string().optional(),
	stop_hook_active: z.boolean().optional(),
});
export const NativeHarness = z.enum(["codex", "claude"]);
export const ResolveAction = z.enum(["received", "retry"]);
