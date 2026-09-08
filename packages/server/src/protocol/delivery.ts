import { z } from "zod";

export const MAX_DELIVERY_REFERENCES = 32;

export const DeliveryIdentity = z.strictObject({ identityId: z.uuid(), runtimeId: z.uuid() });
export type DeliveryIdentity = z.infer<typeof DeliveryIdentity>;

/** Strings prevent lossy JSON/SQLite coercion of stream positions. */
export const DeliveryPosition = z.string().regex(/^(0|[1-9][0-9]{0,19})$/);
export const DeliverySource = z.strictObject({
	chatId: z.uuid(),
	generation: z.iso.datetime(),
});
export const DeliveryCursor = DeliverySource.extend({ position: DeliveryPosition });
export const DeliveryReference = z.strictObject({
	position: DeliveryPosition,
	messageId: z.string().max(256),
	fromAgentId: z.uuid(),
	toAgentId: z.uuid(),
	createdAt: z.string().max(64),
});
export const DeliveryBatch = z.strictObject({
	source: DeliverySource,
	start: DeliveryPosition,
	end: DeliveryPosition,
	tail: DeliveryPosition,
	messages: z.array(DeliveryReference).max(MAX_DELIVERY_REFERENCES),
});
export type DeliverySource = z.infer<typeof DeliverySource>;
export type DeliveryCursor = z.infer<typeof DeliveryCursor>;
export type DeliveryReference = z.infer<typeof DeliveryReference>;
export type DeliveryBatch = z.infer<typeof DeliveryBatch>;

export const MAX_DELIVERY_SOURCES = 64;
export const DeliveryStreamRequest = z
	.strictObject({
		start: z.enum(["tail", "replay", "resume"]),
		checkpoints: z.array(DeliveryCursor).max(MAX_DELIVERY_SOURCES),
	})
	.refine(
		(request) => new Set(request.checkpoints.map((source) => source.chatId)).size === request.checkpoints.length,
		{
			message: "Duplicate chat checkpoints",
		},
	);
export const DeliveryStreamEvent = z.discriminatedUnion("type", [
	DeliveryIdentity.extend({ type: z.literal("hello") }),
	z.strictObject({ type: z.literal("source"), source: DeliveryCursor }),
	z.strictObject({ type: z.literal("initialized") }),
	z.strictObject({ type: z.literal("batch"), batch: DeliveryBatch }),
	z.strictObject({ type: z.literal("heartbeat") }),
	z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string(), retryable: z.boolean() }),
]);
export type DeliveryStreamRequest = z.infer<typeof DeliveryStreamRequest>;
export type DeliveryStreamEvent = z.infer<typeof DeliveryStreamEvent>;
