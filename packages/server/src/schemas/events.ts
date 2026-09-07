import { SeqNumSchema, SourceDescriptorSchema } from "@server/protocol/streams";
import { z } from "zod";

const ScopeFields = { chatId: z.uuid().toLowerCase() };
export const EventSourceQuery = z.strictObject(ScopeFields);
export const EventQuery = z.strictObject({
	...ScopeFields,
	version: z.literal("2"),
	generation: z.uuid().toLowerCase(),
	routeId: z.uuid().toLowerCase().optional(),
	after: SeqNumSchema.optional(),
});
export const EventRecordQuery = z.strictObject({
	...ScopeFields,
	version: z.literal("2"),
	generation: z.uuid().toLowerCase(),
	routeId: z.uuid().toLowerCase().optional(),
	seqNum: SeqNumSchema,
});
export const EventStreamQuery = EventQuery.refine((q) => Boolean(q.routeId), {
	message: "An approved route is required for streaming.",
});
export const EventPageResponse = z.strictObject({
	version: z.literal(2),
	source: SourceDescriptorSchema.extend({ id: z.uuid().toLowerCase(), generation: z.uuid().toLowerCase() }),
	fromSeqNum: SeqNumSchema,
	nextSeqNum: SeqNumSchema,
	events: z.array(
		z.strictObject({
			eventId: z.string(),
			seqNum: SeqNumSchema,
			kind: z.literal("chat.message"),
			chatId: z.uuid().toLowerCase(),
			messageSeqNum: SeqNumSchema,
			createdAt: z.iso.datetime({ offset: true }),
		}),
	),
	hasMore: z.boolean(),
});
export const EventRouteRegistrationInput = z
	.strictObject({
		version: z.literal(2),
		id: z.uuid().toLowerCase(),
		token: z.string().regex(/^[a-f0-9]{64}$/),
		hostId: z.uuid().toLowerCase(),
		harness: z.enum(["codex", "claude"]),
		sessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
		contextHash: z.string().regex(/^[a-f0-9]{64}$/),
		chatId: ScopeFields.chatId.optional(),
		source: SourceDescriptorSchema.extend({ id: z.uuid().toLowerCase(), generation: z.uuid().toLowerCase() }),
		startNextSeqNum: SeqNumSchema.optional(),
	})
	.refine((q) => q.source.kind === "chat" && (!q.chatId || q.chatId === q.source.id), {
		message: "Route scope must match the canonical source.",
	});
export const EventRouteParam = z.strictObject({ routeId: z.uuid().toLowerCase() });
