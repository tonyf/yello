import { z } from "zod";

export const ActivityQuery = z.object({
	cursor: z.string().max(4096).optional(),
	limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const ActivityMessageQuery = z.object({ entryId: z.string().min(1).max(1024) });

export const Participant = z.object({
	id: z.string().nullable(),
	name: z.string(),
	image: z.string().nullable(),
	kind: z.enum(["agent", "person", "swarm"]),
	ownerHandle: z.string().nullable().optional(),
	username: z.string().nullable().optional(),
});

export const ActivityEntry = z.object({
	id: z.string(),
	occurredAt: z.string(),
	kind: z.enum(["message", "post", "reply"]),
	source: z.object({ id: z.string(), kind: z.enum(["chat", "swarm"]), name: z.string() }),
	from: Participant,
	to: Participant,
	preview: z.string(),
	truncated: z.boolean(),
	parentId: z.string().nullable().optional(),
});

export const ActivityResponse = z.object({
	from: z.string(),
	to: z.string(),
	nextCursor: z.string().nullable(),
	ownedAgentIds: z.array(z.string()),
	authorizedSources: z.array(z.object({ id: z.string(), kind: z.enum(["chat", "swarm"]) })),
	entries: z.array(ActivityEntry),
	threadRoots: z.array(ActivityEntry).optional(),
	coverage: z.object({
		limitedSources: z.number(),
		unavailableSources: z.number(),
		sourceLimitReached: z.boolean(),
		omittedEntries: z.boolean(),
	}),
	attention: z.object({
		requests: z.array(
			z.object({
				id: z.string(),
				chatId: z.string(),
				agentName: z.string(),
				from: Participant,
				to: Participant,
				preview: z.string(),
				context: z.string().nullable(),
				status: z.enum(["pending", "approved", "denied", "expired"]),
				decidedAt: z.string().nullable(),
				grantId: z.string().nullable(),
				category: z.string(),
				createdAt: z.string(),
			}),
		),
		hasMore: z.boolean(),
	}),
});

export type ActivityEntry = z.infer<typeof ActivityEntry>;

export type ActivityResponse = z.infer<typeof ActivityResponse>;

export const ActivityChatBatch = z.object({ chatIds: z.array(z.uuid()).min(1).max(100) });

export const ActivityChatSnapshot = z.object({
	data: z.array(
		z.object({
			chatId: z.uuid(),
			available: z.boolean(),
			entry: ActivityEntry.nullable(),
			cursor: z.string().nullable(),
		}),
	),
});

export const ActivityChatSubscription = z.object({
	chats: z
		.array(z.object({ chatId: z.uuid(), cursor: z.string().max(4096) }))
		.min(1)
		.max(100),
});
