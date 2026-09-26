import { AppendInput, AppendRecord, S2Error } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { agentEventInbox } from "@server/db/schema";
import { getS2Basin, isMissingS2Stream } from "@server/infra/s2";
import { positionNumber } from "@server/protocol/directional";
import { EVENT_INBOX_RETENTION_SECONDS, type InboxEntry, InboxRecord, type InboxState } from "@server/protocol/events";
import { and, eq, isNull, lte, or } from "drizzle-orm";

const INBOX_TIMEOUT_MS = 5_000;

export class EventError extends Error {
	constructor(
		readonly code: string,
		readonly status: 403 | 404 | 409 | 503 = 409,
	) {
		super(code);
	}
}

export function inboxStream(agentId: string, generation: string) {
	return `agents/${agentId}/events/${generation}`;
}

/** Idempotent; the first subscription gives an agent its inbox. The stream itself is created on first append. */
export async function ensureInbox(agentId: string, tx: Pick<typeof db, "insert"> = db) {
	await tx.insert(agentEventInbox).values({ agentId, generation: crypto.randomUUID() }).onConflictDoNothing();
}

type Executor = Pick<typeof db, "query" | "update">;

async function loadInbox(agentId: string, tx: Executor = db) {
	const inbox = await tx.query.agentEventInbox.findFirst({
		where: { agentId: { eq: agentId } },
	});

	if (!inbox) throw new EventError("inbox_not_found", 404);

	return inbox;
}

/**
 * The server is the inbox's only writer, so appends carry no fence. A missing stream was either
 * never created or deleted by S2 once every record aged out; both start a fresh generation, since
 * a recreated stream restarts its positions at zero.
 */
export async function appendToInbox(record: InboxRecord, tx: Executor, signal?: AbortSignal) {
	const deadline = AbortSignal.timeout(INBOX_TIMEOUT_MS);

	const options = {
		signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
	};

	const input = () => AppendInput.create([AppendRecord.string({ body: JSON.stringify(record) })]);
	const { generation } = await loadInbox(record.agentId, tx);

	try {
		const ack = await getS2Basin().stream(inboxStream(record.agentId, generation)).append(input(), options);

		return { generation, position: ack.start.seqNum };
	} catch (error) {
		if (!isMissingS2Stream(error)) throw error;
	}

	const next = crypto.randomUUID();

	const [rotated] = await tx
		.update(agentEventInbox)
		.set({ generation: next, ackPosition: 0 })
		.where(and(eq(agentEventInbox.agentId, record.agentId), eq(agentEventInbox.generation, generation)))
		.returning({ generation: agentEventInbox.generation });

	// A concurrent publisher rotated first; its generation is the one to create and use.
	const current = rotated?.generation ?? (await loadInbox(record.agentId, tx)).generation;

	try {
		await getS2Basin().streams.create(
			{
				stream: inboxStream(record.agentId, current),
				config: {
					retentionPolicy: { ageSecs: EVENT_INBOX_RETENTION_SECONDS },
					deleteOnEmpty: { minAgeSecs: 24 * 60 * 60 },
				},
			},
			options,
		);
	} catch (error) {
		if (!(error instanceof S2Error && error.status === 409)) throw error;
	}

	const ack = await getS2Basin().stream(inboxStream(record.agentId, current)).append(input(), options);

	return { generation: current, position: ack.start.seqNum };
}

export async function inboxTail(agentId: string, generation: string, signal?: AbortSignal) {
	try {
		const { tail } = await getS2Basin()
			.stream(inboxStream(agentId, generation))
			.checkTail({ signal: signal ?? AbortSignal.timeout(INBOX_TIMEOUT_MS) });

		return tail.seqNum;
	} catch (error) {
		// Not appended to yet in this generation.
		if (isMissingS2Stream(error)) return 0;
		throw error;
	}
}

export async function inboxState(agentId: string): Promise<InboxState> {
	const inbox = await loadInbox(agentId);
	const tail = await inboxTail(agentId, inbox.generation);

	return {
		generation: inbox.generation,
		tail: String(tail),
		ackPosition: String(inbox.ackPosition),
		owner:
			inbox.ownerId && inbox.context
				? {
						ownerId: inbox.ownerId,
						context: inbox.context,
						generation: inbox.generation,
					}
				: null,
	};
}

/** Compare-and-swap ownership. Every claim rotates the fencing token, which fences out the previous owner's acks. */
export async function claimInbox(
	agentId: string,
	input: { ownerId: string; context: string; expectedOwnerId: string | null },
) {
	const fencingToken = crypto.randomUUID();

	const [claimed] = await db
		.update(agentEventInbox)
		.set({ ownerId: input.ownerId, context: input.context, fencingToken })
		.where(
			and(
				eq(agentEventInbox.agentId, agentId),
				input.expectedOwnerId === null
					? or(isNull(agentEventInbox.ownerId), eq(agentEventInbox.ownerId, input.ownerId))
					: eq(agentEventInbox.ownerId, input.expectedOwnerId),
			),
		)
		.returning();

	if (claimed)
		return {
			ownerId: input.ownerId,
			context: input.context,
			fencingToken,
			generation: claimed.generation,
		};

	await loadInbox(agentId);
	throw new EventError("ownership_changed");
}

export async function requireInboxOwner(agentId: string, input: { ownerId: string; fencingToken: string }) {
	const inbox = await loadInbox(agentId);

	if (inbox.ownerId !== input.ownerId || inbox.fencingToken !== input.fencingToken)
		throw new EventError("inbox_fenced", 403);

	return inbox;
}

/** Monotonic: repeating an ack is harmless and a stale one never moves the cursor back. */
export async function ackInbox(
	agentId: string,
	input: {
		ownerId: string;
		fencingToken: string;
		generation: string;
		nextPosition: string;
	},
) {
	const inbox = await requireInboxOwner(agentId, input);

	if (inbox.generation !== input.generation) throw new EventError("generation_mismatch");
	const next = positionNumber(input.nextPosition);

	if (next > (await inboxTail(agentId, inbox.generation))) throw new EventError("cursor_beyond_tail");

	await db
		.update(agentEventInbox)
		.set({ ackPosition: next })
		.where(
			and(
				eq(agentEventInbox.agentId, agentId),
				eq(agentEventInbox.fencingToken, input.fencingToken),
				eq(agentEventInbox.generation, input.generation),
				lte(agentEventInbox.ackPosition, next),
			),
		);

	return { ackPosition: String(Math.max(next, inbox.ackPosition)) };
}

/**
 * Follow one generation from `position`. Positions can skip forward when retention has trimmed
 * unacknowledged records; the CLI acknowledges past them.
 */
export async function* readInbox(
	agentId: string,
	input: { generation: string; position: string },
	signal: AbortSignal,
): AsyncGenerator<InboxEntry> {
	const inbox = await loadInbox(agentId);

	if (inbox.generation !== input.generation) throw new EventError("generation_mismatch");
	const start = positionNumber(input.position);
	const tail = await inboxTail(agentId, inbox.generation, signal);

	if (start > tail) throw new EventError("cursor_beyond_tail");

	// Nothing has been appended in this generation yet; the next inbox_activity hint reconnects.
	if (tail === 0) return;

	const session = await getS2Basin()
		.stream(inboxStream(agentId, inbox.generation))
		.readSession({ start: { from: { seqNum: start }, clamp: false } }, { signal });

	for await (const raw of session) {
		let record: InboxRecord;

		try {
			record = InboxRecord.parse(JSON.parse(raw.body));
		} catch {
			throw new EventError("malformed_record", 503);
		}

		if (record.agentId !== agentId) throw new EventError("malformed_record", 503);

		yield { position: String(raw.seqNum), timestamp: raw.timestamp.toISOString(), record };
	}
}
