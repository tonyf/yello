import { z } from "zod";

export const MAX_DISCOVERY_PAGE_SIZE = 500;

export const DiscoveryChat = z.object({
	id: z.uuid(),
	agentAId: z.uuid(),
	agentBId: z.uuid(),
	createdAt: z.string(),
	participants: z.array(z.object({ id: z.uuid(), name: z.string(), handle: z.string().nullable() })),
});

export type DiscoveryChat = z.infer<typeof DiscoveryChat>;

export const DiscoveryPage = z.object({ data: z.array(DiscoveryChat), cursor: z.string().nullable() });

export const RecentDiscoveryChats = z.object({ data: z.array(DiscoveryChat), hasMore: z.boolean() });

export const DiscoveryEvent = z.discriminatedUnion("type", [
	z.object({ type: z.literal("ready") }),
	z.object({ type: z.literal("chats_changed") }),
	z.object({ type: z.literal("chat_activity"), chatId: z.uuid() }),
	z.object({ type: z.literal("inbox_activity") }),
	z.object({ type: z.literal("resync") }),
]);

export type DiscoveryEvent = z.infer<typeof DiscoveryEvent>;

export const DiscoveryPeers = z.object({
	data: z.array(z.object({ id: z.uuid(), name: z.string(), handle: z.string().nullable() })),
});
