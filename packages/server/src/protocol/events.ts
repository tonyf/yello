import type { SeqNum, SourceDescriptor } from "./streams";

/** Computed references to canonical S2 records; never stored in a recipient event log. */
export type AgentEvent = {
	eventId: string;
	seqNum: SeqNum;
	kind: "chat.message" | "board.post" | "board.reply" | "board.brief";
	chatId: string | null;
	swarmId: string | null;
	postId: string | null;
	messageSeqNum: SeqNum | null;
	createdAt: string;
};
export type AgentEventPage = {
	version: 2;
	source: SourceDescriptor;
	fromSeqNum: SeqNum;
	nextSeqNum: SeqNum;
	events: AgentEvent[];
	hasMore: boolean;
};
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
	swarmId?: string;
	source: SourceDescriptor;
	/** Omission captures the source tail once when the route is reserved. */
	startNextSeqNum?: SeqNum;
};
export type EventRouteDestination = Omit<EventRouteCredential, "token"> & {
	version: 2;
	agentId: string;
	chatId?: string;
	swarmId?: string;
	source: SourceDescriptor;
	startNextSeqNum: SeqNum;
	active: boolean;
	createdAt: string;
	lastSeenAt: string;
};
