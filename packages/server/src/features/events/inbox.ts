import { AppendInput, AppendRecord, S2Error } from "@s2-dev/streamstore";
import { db, type DbTransaction } from "@server/db";
import { agentEventInbox } from "@server/db/schema";
import { getS2Basin, isMissingS2Stream } from "@server/infra/s2";
import { positionNumber } from "@server/protocol/directional";
import {
	EVENT_INBOX_RETENTION_SECONDS,
	INBOX_LEASE_SECONDS,
	type InboxEntry,
	InboxRecord,
	type InboxState,
} from "@server/protocol/events";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";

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

type Executor = Pick<typeof db, "query" | "insert">;

/** The generation is also the S2 writer identity. A recreated stream has no matching fence. */
async function createInboxStream(agentId: string, generation: string, signal: AbortSignal) {
	const basin = getS2Basin();
	await basin.streams.create(
		{
			stream: inboxStream(agentId, generation),
			config: { retentionPolicy: { ageSecs: EVENT_INBOX_RETENTION_SECONDS } },
		},
		{ signal },
	);

	const ack = await basin
		.stream(inboxStream(agentId, generation))
		.append(AppendInput.create([AppendRecord.fence(generation, Date.now())], { matchSeqNum: 0, fencingToken: "" }), {
			signal,
		});

	if (ack.start.seqNum !== 0 || ack.end.seqNum !== 1) throw new EventError("append_uncertain", 503);
	// The fence append can auto-create a stream deleted after create; confirm its retention before publishing the generation.
	await basin.streams.reconfigure(
		{
			stream: inboxStream(agentId, generation),
			retentionPolicy: { ageSecs: EVENT_INBOX_RETENTION_SECONDS },
		},
		{ signal },
	);
}

/**
 * Idempotent; the first subscription gives an agent its inbox. The basin creates streams on append,
 * so the stream is created here, inside the subscribing transaction, to carry its retention.
 */
export async function ensureInbox(agentId: string, tx: Executor = db) {
	const [created] = await tx
		.insert(agentEventInbox)
		.values({ agentId, generation: crypto.randomUUID(), ackPosition: 1 })
		.onConflictDoNothing()
		.returning();

	if (!created) return;

	await createInboxStream(agentId, created.generation, AbortSignal.timeout(INBOX_TIMEOUT_MS));
}

async function loadInbox(agentId: string, tx: Pick<typeof db, "query"> = db) {
	const inbox = await tx.query.agentEventInbox.findFirst({ where: { agentId: { eq: agentId } } });

	if (!inbox) throw new EventError("inbox_not_found", 404);

	return inbox;
}

async function rotateWritableInbox(agentId: string, tx: DbTransaction, signal: AbortSignal) {
	const generation = crypto.randomUUID();
	await createInboxStream(agentId, generation, signal);
	await tx
		.update(agentEventInbox)
		.set({
			generation,
			ackPosition: 1,
			ownerId: null,
			context: null,
			fencingToken: null,
			leaseExpiresAt: null,
		})
		.where(eq(agentEventInbox.agentId, agentId));

	return { generation, tail: 1 };
}

async function writableInbox(agentId: string, tx: DbTransaction, signal: AbortSignal) {
	const [inbox] = await tx.select().from(agentEventInbox).where(eq(agentEventInbox.agentId, agentId)).for("update");

	if (!inbox) throw new EventError("inbox_not_found", 404);

	try {
		const tail = await inboxTail(agentId, inbox.generation, signal);

		if (tail < inbox.ackPosition) return rotateWritableInbox(agentId, tx, signal);

		return { generation: inbox.generation, tail };
	} catch (error) {
		if (!(error instanceof EventError && error.code === "inbox_unavailable")) throw error;

		return rotateWritableInbox(agentId, tx, signal);
	}
}

/** The database inbox lock serializes server writers. Conditional appends reject a stream reset during I/O. */
export async function appendToInbox(record: InboxRecord, tx: DbTransaction, parent?: AbortSignal) {
	const signal = AbortSignal.any([AbortSignal.timeout(INBOX_TIMEOUT_MS), ...(parent ? [parent] : [])]);
	let writable = await writableInbox(record.agentId, tx, signal);

	const append = (target: typeof writable) =>
		getS2Basin()
			.stream(inboxStream(record.agentId, target.generation))
			.append(
				AppendInput.create([AppendRecord.string({ body: JSON.stringify(record) })], {
					matchSeqNum: target.tail,
					fencingToken: target.generation,
				}),
				{ signal },
			);

	let ack;

	try {
		ack = await append(writable);
	} catch (error) {
		if (!(error instanceof S2Error && error.status === 412)) throw error;

		const tail = await inboxTail(record.agentId, writable.generation, signal).catch((cause) => {
			if (cause instanceof EventError && cause.code === "inbox_unavailable") return 0;
			throw cause;
		});

		// An advanced tail may be this append with a lost ACK; preserve it for a stable-ID retry.
		if (tail > writable.tail) throw new EventError("inbox_changed", 503);
		writable = await rotateWritableInbox(record.agentId, tx, signal);
		ack = await append(writable);
	}

	if (ack.start.seqNum !== writable.tail || ack.end.seqNum !== writable.tail + 1)
		throw new EventError("append_uncertain", 503);

	return { generation: writable.generation, position: ack.start.seqNum };
}

export async function inboxTail(agentId: string, generation: string, signal?: AbortSignal) {
	try {
		const { tail } = await getS2Basin()
			.stream(inboxStream(agentId, generation))
			.checkTail({ signal: signal ?? AbortSignal.timeout(INBOX_TIMEOUT_MS) });

		return tail.seqNum;
	} catch (error) {
		if (isMissingS2Stream(error)) throw new EventError("inbox_unavailable", 503);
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
						leaseExpiresAt: inbox.leaseExpiresAt?.toISOString() ?? null,
					}
				: null,
	};
}

const lease = () => sql`now() + make_interval(secs => ${INBOX_LEASE_SECONDS})`;

/**
 * Compare-and-swap ownership. Without an expected owner, a claim succeeds when the inbox is unowned, already
 * this owner's, or its owner's lease lapsed; naming the current owner takes the inbox over explicitly.
 * Every claim rotates the fencing token, which fences out the previous owner's acks.
 */
export async function claimInbox(
	agentId: string,
	input: { ownerId: string; context: string; expectedOwnerId: string | null },
) {
	const fencingToken = crypto.randomUUID();

	const [claimed] = await db
		.update(agentEventInbox)
		.set({ ownerId: input.ownerId, context: input.context, fencingToken, leaseExpiresAt: lease() })
		.where(
			and(
				eq(agentEventInbox.agentId, agentId),
				input.expectedOwnerId === null
					? or(
							isNull(agentEventInbox.ownerId),
							eq(agentEventInbox.ownerId, input.ownerId),
							lt(agentEventInbox.leaseExpiresAt, sql`now()`),
						)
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
			ackPosition: String(claimed.ackPosition),
		};

	await loadInbox(agentId);
	throw new EventError("ownership_changed");
}

/** The owner's heartbeat: renews its lease, or fails once another session has claimed the inbox. */
export async function renewInboxLease(agentId: string, input: { ownerId: string; fencingToken: string }) {
	const [renewed] = await db
		.update(agentEventInbox)
		.set({ leaseExpiresAt: lease() })
		.where(
			and(
				eq(agentEventInbox.agentId, agentId),
				eq(agentEventInbox.ownerId, input.ownerId),
				eq(agentEventInbox.fencingToken, input.fencingToken),
			),
		)
		.returning({ agentId: agentEventInbox.agentId });

	if (renewed) return;

	await loadInbox(agentId);
	throw new EventError("inbox_fenced", 403);
}

/** A cleanly closing owner hands the inbox back, so the next session claims it without waiting out the lease. */
export async function releaseInbox(agentId: string, input: { ownerId: string; fencingToken: string }) {
	const released = await db
		.update(agentEventInbox)
		.set({ ownerId: null, context: null, fencingToken: null, leaseExpiresAt: null })
		.where(
			and(
				eq(agentEventInbox.agentId, agentId),
				eq(agentEventInbox.ownerId, input.ownerId),
				eq(agentEventInbox.fencingToken, input.fencingToken),
			),
		)
		.returning({ agentId: agentEventInbox.agentId });

	return { released: released.length > 0 };
}

async function requireInboxOwner(agentId: string, input: { ownerId: string; fencingToken: string }) {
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

	const [acked] = await db
		.update(agentEventInbox)
		.set({ ackPosition: sql`greatest(${agentEventInbox.ackPosition}, ${next})`, leaseExpiresAt: lease() })
		.where(
			and(
				eq(agentEventInbox.agentId, agentId),
				eq(agentEventInbox.ownerId, input.ownerId),
				eq(agentEventInbox.fencingToken, input.fencingToken),
				eq(agentEventInbox.generation, input.generation),
			),
		)
		.returning({ ackPosition: agentEventInbox.ackPosition });

	// Another claim landed after the ownership check.
	if (!acked) throw new EventError("inbox_fenced", 403);

	return { ackPosition: String(acked.ackPosition) };
}

/**
 * Open one generation from `position`. Validation and the S2 session happen before the caller responds;
 * records are read afterwards. Positions skip forward when retention trimmed unacknowledged records.
 */
export async function openInbox(agentId: string, input: { generation: string; position: string }, signal: AbortSignal) {
	const inbox = await loadInbox(agentId);

	if (inbox.generation !== input.generation) throw new EventError("generation_mismatch");
	const start = positionNumber(input.position);

	if (start > (await inboxTail(agentId, inbox.generation, signal))) throw new EventError("cursor_beyond_tail");

	const session = await getS2Basin()
		.stream(inboxStream(agentId, inbox.generation))
		.readSession({ start: { from: { seqNum: start }, clamp: false } }, { signal });

	return (async function* (): AsyncGenerator<InboxEntry> {
		for await (const raw of session) {
			if (raw.headers.some(([key, value]) => key === "" && value === "fence")) continue;
			let record: InboxRecord;

			try {
				record = InboxRecord.parse(JSON.parse(raw.body));
			} catch {
				throw new EventError("malformed_record", 503);
			}

			if (record.agentId !== agentId) throw new EventError("malformed_record", 503);

			yield { position: String(raw.seqNum), timestamp: raw.timestamp.toISOString(), record };
		}
	})();
}
