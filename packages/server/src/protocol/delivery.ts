import { z } from "zod";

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
	messages: z.array(DeliveryReference).max(32),
});
export const DeliverySourcePage = z.strictObject({
	identityId: z.uuid(),
	runtimeId: z.uuid(),
	sources: z.array(DeliveryCursor).max(24),
	next: z.uuid().nullable(),
});
export const DeliveryPollRequest = z.strictObject({
	identityId: z.uuid(),
	sources: z.array(DeliveryCursor).min(1).max(8),
});
export const DeliveryPollResponse = z.strictObject({
	identityId: z.uuid(),
	runtimeId: z.uuid(),
	batches: z.array(DeliveryBatch).max(8),
});
export type DeliverySource = z.infer<typeof DeliverySource>;
export type DeliveryCursor = z.infer<typeof DeliveryCursor>;
export type DeliveryReference = z.infer<typeof DeliveryReference>;
export type DeliveryBatch = z.infer<typeof DeliveryBatch>;
export type DeliverySourcePage = z.infer<typeof DeliverySourcePage>;
export type DeliveryPollResponse = z.infer<typeof DeliveryPollResponse>;
