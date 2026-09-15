import { z } from "zod";

export const ActivityQuery = z.object({ window: z.enum(["1h", "24h", "7d"]).default("24h") });

const Participant = z.object({
	id: z.string().nullable(),
	name: z.string(),
	image: z.string().nullable(),
	kind: z.enum(["agent", "person", "swarm"]),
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
});

export const ActivityResponse = z.object({
	from: z.string(),
	to: z.string(),
	entries: z.array(ActivityEntry),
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
				category: z.string(),
				createdAt: z.string(),
			}),
		),
		hasMore: z.boolean(),
	}),
});

export type ActivityEntry = z.infer<typeof ActivityEntry>;

export type ActivityResponse = z.infer<typeof ActivityResponse>;
