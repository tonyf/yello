import { z } from "zod";
import { type SeqNum, SeqNumSchema, type SourceDescriptor, SourceDescriptorSchema } from "./streams";

/** Shared wire schemas keep server responses and client validation in agreement. */
export const EVENT_PAGE_RECORDS = 100;
export const AgentEventSchema = z.object({
	eventId: z.string().min(1),
	seqNum: SeqNumSchema,
	kind: z.literal("chat.message"),
	chatId: z.uuid(),
	messageSeqNum: SeqNumSchema,
	createdAt: z.iso.datetime({ offset: true }),
});
export type AgentEvent = z.infer<typeof AgentEventSchema>;

/** Computed references to canonical S2 records; never a separate recipient event log. */
export const AgentEventPageSchema = z.object({
	version: z.literal(2),
	source: SourceDescriptorSchema,
	fromSeqNum: SeqNumSchema,
	nextSeqNum: SeqNumSchema,
	events: z.array(AgentEventSchema).max(EVENT_PAGE_RECORDS),
	hasMore: z.boolean(),
});
export type AgentEventPage = z.infer<typeof AgentEventPageSchema>;
export type EventSource = { source: SourceDescriptor; tailNextSeqNum: SeqNum };

/** The bearer token stays on the approved destination and is never returned by route listings. */
export type EventRouteCredential = {
	id: string;
	token: string;
	hostId: string;
	harness: "codex" | "claude";
	sessionId: string;
	contextHash: string;
};
export type EventRouteRegistration = EventRouteCredential & {
	version: 2;
	chatId?: string;
	source: SourceDescriptor;
	/** Omission captures the source tail once when the route is reserved. */
	startNextSeqNum?: SeqNum;
};
export type EventRouteDestination = Omit<EventRouteCredential, "token"> & {
	version: 2;
	agentId: string;
	chatId?: string;
	source: SourceDescriptor;
	startNextSeqNum: SeqNum;
	active: boolean;
	createdAt: string;
	lastSeenAt: string;
};
