import { Position } from "@server/protocol/directional";
import { EventInstruction, EventKeyPattern, EventSubscription, EventType, InboundEvent } from "@server/protocol/events";
import { z } from "zod";

export const SubscribeBody = z.strictObject({
	type: EventType,
	key: EventKeyPattern.nullable(),
	instruction: EventInstruction.nullable(),
});

export const SubscriptionParams = z.strictObject({ subscriptionId: z.uuid() });

export const OwnerSubscriptionQuery = z.strictObject({ agentId: z.uuid().optional() });

// Response shapes are plain objects so an installed CLI or SDK drops fields a newer server adds.
export const SubscriptionList = z.object({ data: z.array(EventSubscription) });

export const PublishBody = z.strictObject({ event: InboundEvent, subscriptionId: z.uuid().optional() });

export const PublishResponse = z.object({
	eventId: z.string(),
	deliveries: z.array(
		z.object({
			agentId: z.uuid(),
			subscriptionId: z.uuid(),
			deliveryId: z.uuid(),
			status: z.enum(["delivered", "duplicate"]),
		}),
	),
	unevaluated: z.array(z.object({ subscriptionId: z.uuid(), reason: z.enum(["unavailable", "uncertain"]) })),
});

export const InboxClaimBody = z.strictObject({
	ownerId: z.uuid(),
	context: z.string().min(1).max(1024),
	expectedOwnerId: z.uuid().nullable(),
});

export const InboxClaim = z.object({
	ownerId: z.uuid(),
	context: z.string(),
	fencingToken: z.uuid(),
	generation: z.uuid(),
	ackPosition: Position,
});

export const InboxProof = z.strictObject({ ownerId: z.uuid(), fencingToken: z.uuid() });

export const InboxAckBody = InboxProof.extend({ generation: z.uuid(), nextPosition: Position });

export const InboxStreamQuery = z.strictObject({ generation: z.uuid(), position: Position });
