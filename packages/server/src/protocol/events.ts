import { z } from "zod";
import { DirectionalStreamError, Position } from "./directional";
import { sseFrames } from "./sse";

export const MAX_EVENT_SUBSCRIPTIONS = 20;

/** Keeps one event inside a single CLI delivery batch. */
export const MAX_EVENT_PAYLOAD_BYTES = 32 * 1024;

/** Inbox records are delivery notices, not history. S2 retention trims them after ten days. */
export const EVENT_INBOX_RETENTION_SECONDS = 10 * 24 * 60 * 60;

export const EventRoutingDecision = z.strictObject({
	subscriptionId: z.uuid(),
	agentId: z.uuid(),
	runtimeId: z.uuid().nullable(),
	type: z.string(),
	key: z.string().nullable(),
	instruction: z.string().nullable(),
	outcome: z.enum(["pending", "matches", "does_not_match", "uncertain", "unavailable", "revoked"]),
	blockedReason: z.literal("unavailable").nullable(),
	/** Internal retry fairness; older stored snapshots begin with no attempted evaluations. */
	evaluationAttempts: z.number().int().nonnegative().default(0),
});

export type EventRoutingDecision = z.infer<typeof EventRoutingDecision>;

export const EventType = z
	.string()
	.max(100)
	.regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, "Event types use letters, digits, and . _ : / -");

/** Printable ASCII without spaces; `*` is reserved for subscription prefixes. */
export const EventKey = z
	.string()
	.max(256)
	.regex(/^[!-)+-~]+$/, "Event keys are printable ASCII without spaces or *");

/** An exact key, or a prefix ending in a single trailing `*`. */
export const EventKeyPattern = z
	.string()
	.max(257)
	.regex(/^[!-)+-~]*\*?$/, "Use an exact key or a prefix ending in *")
	.refine((pattern) => pattern !== "" && pattern !== "*", "Omit the key to match every key");

export const EventInstruction = z.string().trim().min(1).max(2000);

export const EventSubscriptionInput = z.strictObject({
	type: EventType,
	key: EventKeyPattern.nullable(),
	instruction: EventInstruction.nullable(),
});

/** CloudEvents-shaped: `id` is unique per `type`, the way CloudEvents scopes `id` to `source`. */
export const InboundEvent = z.strictObject({
	id: z.string().min(1).max(200),
	type: EventType,
	key: EventKey,
	payload: z
		.json()
		.refine(
			(payload) => new TextEncoder().encode(JSON.stringify(payload)).length <= MAX_EVENT_PAYLOAD_BYTES,
			"Event payloads must fit within 32 KiB of JSON",
		),
	occurredAt: z.iso.datetime({ offset: true }).optional(),
});

export type InboundEvent = z.infer<typeof InboundEvent>;

export function matchesKey(pattern: string | null, key: string) {
	if (pattern === null) return true;

	return pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern;
}

export const EventSubscription = z.object({
	id: z.uuid(),
	agentId: z.uuid(),
	type: EventType,
	key: EventKeyPattern.nullable(),
	instruction: EventInstruction.nullable(),
	createdAt: z.iso.datetime(),
});

export type EventSubscription = z.infer<typeof EventSubscription>;

export const InboxRecord = z.strictObject({
	v: z.literal(1),
	type: z.literal("event.delivery"),
	deliveryId: z.uuid(),
	agentId: z.uuid(),
	subscriptionId: z.uuid(),
	instruction: EventInstruction.nullable(),
	event: InboundEvent,
	matchedAt: z.iso.datetime(),
});

export type InboxRecord = z.infer<typeof InboxRecord>;

export const InboxEntry = z.object({
	position: Position,
	timestamp: z.iso.datetime(),
	record: InboxRecord,
});

export type InboxEntry = z.infer<typeof InboxEntry>;

/** How long a claim lasts without a heartbeat. Owners renew it through the ownership check. */
export const INBOX_LEASE_SECONDS = 90;

export const InboxOwner = z.object({
	ownerId: z.uuid(),
	context: z.string(),
	generation: z.uuid(),
	leaseExpiresAt: z.iso.datetime().nullable(),
});

export const InboxState = z.object({
	generation: z.uuid(),
	tail: Position,
	ackPosition: Position,
	owner: InboxOwner.nullable(),
});

export type InboxState = z.infer<typeof InboxState>;

/** Decode `GET /api/inbox/stream`. A server `error` frame throws a DirectionalStreamError carrying its code. */
export async function* inboxEvents(response: Pick<Response, "body">, signal: AbortSignal): AsyncGenerator<InboxEntry> {
	for await (const frame of sseFrames(response, signal)) {
		const lines = frame.split("\n");

		const event = lines
			.find((line) => line.startsWith("event:"))
			?.slice(6)
			.trim();

		const data = lines
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trimStart())
			.join("\n");

		if (event === "error")
			throw new DirectionalStreamError(z.object({ error: z.string() }).parse(JSON.parse(data)).error);

		if (event === "record") yield InboxEntry.parse(JSON.parse(data));
	}
}

/** One writer identity per event inbox generation. */
export function inboxStream(agentId: string, generation: string) {
	return `agents/${agentId}/events/${generation}`;
}
