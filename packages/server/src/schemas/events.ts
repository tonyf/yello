import { SeqNumSchema, SourceDescriptorSchema } from "@server/protocol/streams";
import { z } from "zod";

const ScopeFields = { chatId: z.uuid().toLowerCase().optional(), swarmId: z.uuid().toLowerCase().optional() };
const oneScope = (value: { chatId?: string; swarmId?: string }) => Boolean(value.chatId) !== Boolean(value.swarmId);
export const EventSourceQuery = z
	.object(ScopeFields)
	.refine(oneScope, { message: "Choose exactly one chat or swarm." });
export const EventQuery = z
	.object({
		...ScopeFields,
		version: z.literal("2"),
		generation: z.uuid().toLowerCase(),
		routeId: z.uuid().toLowerCase().optional(),
		after: SeqNumSchema.optional(),
	})
	.refine(oneScope, { message: "Choose exactly one chat or swarm." });
export const EventRecordQuery = z
	.object({
		...ScopeFields,
		version: z.literal("2"),
		generation: z.uuid().toLowerCase(),
		routeId: z.uuid().toLowerCase().optional(),
		seqNum: SeqNumSchema,
	})
	.refine(oneScope, { message: "Choose exactly one chat or swarm." });
export const EventStreamQuery = EventQuery.refine((q) => Boolean(q.routeId), {
	message: "An approved route is required for streaming.",
});
export const EventPageResponse = z.object({
	version: z.literal(2),
	source: SourceDescriptorSchema.extend({ id: z.uuid().toLowerCase(), generation: z.uuid().toLowerCase() }),
	fromSeqNum: SeqNumSchema,
	nextSeqNum: SeqNumSchema,
	events: z.array(
		z.object({
			eventId: z.string(),
			seqNum: SeqNumSchema,
			kind: z.enum(["chat.message", "board.post", "board.reply", "board.brief"]),
			chatId: z.uuid().toLowerCase().nullable(),
			swarmId: z.uuid().toLowerCase().nullable(),
			postId: z.uuid().toLowerCase().nullable(),
			messageSeqNum: SeqNumSchema.nullable(),
			createdAt: z.iso.datetime({ offset: true }),
		}),
	),
	hasMore: z.boolean(),
});
export const EventRouteRegistrationInput = z
	.object({
		version: z.literal(2),
		id: z.uuid().toLowerCase(),
		token: z.string().regex(/^[a-f0-9]{64}$/),
		hostId: z.uuid().toLowerCase(),
		harness: z.enum(["codex", "claude"]),
		sessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
		contextHash: z.string().regex(/^[a-f0-9]{64}$/),
		...ScopeFields,
		source: SourceDescriptorSchema.extend({ id: z.uuid().toLowerCase(), generation: z.uuid().toLowerCase() }),
		startNextSeqNum: SeqNumSchema.optional(),
	})
	.refine(
		(q) =>
			(!q.chatId || (q.source.kind === "chat" && q.chatId === q.source.id)) &&
			(!q.swarmId || (q.source.kind === "swarm" && q.swarmId === q.source.id)),
		{ message: "Route scope must match the canonical source." },
	);
export const EventRouteParam = z.object({ routeId: z.uuid().toLowerCase() });
