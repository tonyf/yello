import { type S2Basin, SeqNumMismatchError } from "@s2-dev/streamstore";
import { type DbTransaction, db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import {
	type ChatAppendResult,
	type ChatMessageRecord,
	deriveClientMessageId,
	hashChatMessage,
	signChatMessage,
} from "@server/features/chat/chat-message";
import { PermissionRequiredError, prepareOutboundMessage } from "@server/features/data-sharing/enforcement";
import { markGrantRevealsDelivered, persistGrantReveals } from "@server/features/data-sharing/grant-reveals";
import { appendJsonRecord, chatStreamName, checkTailOrEmpty } from "@server/infra/s2";
import { and, eq } from "drizzle-orm";

type Awaitable<T> = T | Promise<T>;

type Delivery = typeof schema.chatMessageDelivery.$inferSelect;
type DeliveryPatch = Partial<
	Pick<Delivery, "append" | "completedAt" | "expectedSeqNum" | "message" | "pendingRevealGrantIds">
>;

function encodeDeliveryPatch(patch: DeliveryPatch) {
	return {
		...patch,
		...(patch.message !== undefined ? { message: patch.message === null ? null : toJsonb(patch.message) } : {}),
		...(patch.pendingRevealGrantIds !== undefined
			? { pendingRevealGrantIds: toJsonb(patch.pendingRevealGrantIds) }
			: {}),
		...(patch.append !== undefined ? { append: patch.append === null ? null : toJsonb(patch.append) } : {}),
	};
}

type LockedResult<T> = {
	value: T;
	patch?: DeliveryPatch;
};

export type ChatMessageSendInput<Basin = S2Basin> = {
	basin: Basin;
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	content: string;
	clientMessageId: string;
};

export type ChatMessageDeliveryRepository = {
	reserve(input: {
		chatId: string;
		fromAgentId: string;
		clientMessageKeySha256: string;
		requestContentSha256: string;
	}): Promise<Delivery>;
	withLock<T>(
		id: string,
		operation: (delivery: Delivery, transaction?: DbTransaction) => Promise<LockedResult<T>>,
	): Promise<T>;
};

export type ChatMessageIdempotencyDependencies<Basin> = {
	repository: ChatMessageDeliveryRepository;
	hashIdempotencyKey(clientMessageId: string): Awaitable<string>;
	deriveId(input: { chatId: string; fromAgentId: string; clientMessageId: string }): Awaitable<string>;
	hashContent(content: string): Awaitable<string>;
	build(
		input: ChatMessageSendInput<Basin> & { derivedClientMessageId: string },
		transaction?: DbTransaction,
	): Promise<{
		message: ChatMessageRecord;
		pendingRevealGrantIds: string[];
	}>;
	checkTail(basin: Basin, chatId: string): Promise<number>;
	append(
		basin: Basin,
		chatId: string,
		message: ChatMessageRecord,
		expectedSeqNum: number,
	): Promise<ChatAppendResult["append"]>;
	recover(
		basin: Basin,
		chatId: string,
		message: ChatMessageRecord,
		fromSeqNum: number,
		toSeqNum: number,
	): Promise<ChatAppendResult["append"] | null>;
	load(
		basin: Basin,
		input: Pick<ChatMessageSendInput<Basin>, "chatId" | "fromAgentId" | "toAgentId">,
		seqNum: number,
	): Promise<ChatMessageRecord>;
	getSequenceMismatch(error: unknown): number | null;
	markRevealsDelivered(grantIds: string[], transaction?: DbTransaction): Promise<void>;
};

export class ClientMessageIdConflictError extends Error {
	readonly code = "client_message_id_conflict";

	constructor() {
		super("clientMessageId is already associated with different content");
		this.name = "ClientMessageIdConflictError";
	}
}

/**
 * Creates a durable sender. The repository row is the cross-process mutex;
 * S2's matchSeqNum condition resolves ambiguous appends without duplicating a
 * record after a process or network failure.
 */
export function createIdempotentChatMessageSender<Basin>(dependencies: ChatMessageIdempotencyDependencies<Basin>) {
	return async (input: ChatMessageSendInput<Basin>): Promise<ChatAppendResult> => {
		const clientMessageKeySha256 = await dependencies.hashIdempotencyKey(input.clientMessageId);
		const requestContentSha256 = await dependencies.hashContent(input.content);

		const reservation = await dependencies.repository.reserve({
			chatId: input.chatId,
			fromAgentId: input.fromAgentId,
			clientMessageKeySha256,
			requestContentSha256,
		});

		assertMatchingRequest(reservation, requestContentSha256);

		/*
		 * Hydration and delivery use separate row-lock transactions. Database
		 * work performed by either phase uses that same transaction so local
		 * PGlite does not deadlock while a transaction owns its connection.
		 */
		await dependencies.repository.withLock(reservation.id, async (delivery, transaction) => {
			assertMatchingRequest(delivery, requestContentSha256);

			if (delivery.message || delivery.append) {
				return { value: undefined };
			}

			const derivedClientMessageId = await dependencies.deriveId(input);
			const built = await dependencies.build(
				{
					...input,
					derivedClientMessageId,
				},
				transaction,
			);
			const expectedSeqNum = await dependencies.checkTail(input.basin, input.chatId);

			return {
				value: undefined,
				patch: {
					message: built.message,
					pendingRevealGrantIds: [...new Set(built.pendingRevealGrantIds)],
					expectedSeqNum,
				},
			};
		});

		return dependencies.repository.withLock(reservation.id, (delivery, transaction) =>
			resolveDelivery(dependencies, input, requestContentSha256, delivery, transaction),
		);
	};
}

async function resolveDelivery<Basin>(
	dependencies: ChatMessageIdempotencyDependencies<Basin>,
	input: ChatMessageSendInput<Basin>,
	requestContentSha256: string,
	delivery: Delivery,
	transaction?: DbTransaction,
): Promise<LockedResult<ChatAppendResult>> {
	assertMatchingRequest(delivery, requestContentSha256);

	if (delivery.append) {
		const message = await dependencies.load(input.basin, input, delivery.append.start.seqNum);
		return { value: { message, append: delivery.append, duplicate: true } };
	}

	if (!delivery.message || delivery.expectedSeqNum === null) {
		throw new Error("Chat message delivery was not hydrated");
	}

	const { append, duplicate } = await appendOrRecover(
		dependencies,
		input.basin,
		input.chatId,
		delivery.message,
		delivery.expectedSeqNum,
	);
	await dependencies.markRevealsDelivered(delivery.pendingRevealGrantIds, transaction);

	return {
		value: { message: delivery.message, append, duplicate },
		patch: {
			append,
			completedAt: new Date(),
			message: null,
			pendingRevealGrantIds: [],
		},
	};
}

async function appendOrRecover<Basin>(
	dependencies: ChatMessageIdempotencyDependencies<Basin>,
	basin: Basin,
	chatId: string,
	message: ChatMessageRecord,
	initialExpectedSeqNum: number,
): Promise<Pick<ChatAppendResult, "append" | "duplicate">> {
	let expectedSeqNum = initialExpectedSeqNum;

	for (;;) {
		try {
			return { append: await dependencies.append(basin, chatId, message, expectedSeqNum), duplicate: false };
		} catch (error) {
			const actualSeqNum = dependencies.getSequenceMismatch(error);
			if (actualSeqNum === null) throw error;

			const recovered = await dependencies.recover(basin, chatId, message, expectedSeqNum, actualSeqNum);
			if (recovered) return { append: recovered, duplicate: true };

			expectedSeqNum = actualSeqNum;
		}
	}
}

function assertMatchingRequest(delivery: Delivery, requestContentSha256: string) {
	if (delivery.requestContentSha256 !== requestContentSha256) {
		throw new ClientMessageIdConflictError();
	}
}

const repository: ChatMessageDeliveryRepository = {
	async reserve(input) {
		const [created] = await db.insert(schema.chatMessageDelivery).values(input).onConflictDoNothing().returning();

		if (created) {
			return created;
		}

		const [existing] = await db
			.select()
			.from(schema.chatMessageDelivery)
			.where(
				and(
					eq(schema.chatMessageDelivery.chatId, input.chatId),
					eq(schema.chatMessageDelivery.fromAgentId, input.fromAgentId),
					eq(schema.chatMessageDelivery.clientMessageKeySha256, input.clientMessageKeySha256),
				),
			)
			.limit(1);

		if (!existing) {
			throw new Error("Chat message delivery reservation disappeared");
		}

		return existing;
	},

	async withLock<T>(
		id: string,
		operation: (delivery: Delivery, transaction?: DbTransaction) => Promise<LockedResult<T>>,
	) {
		let permissionError: PermissionRequiredError | undefined;
		const value = await db.transaction(async (tx) => {
			const [delivery] = await tx
				.select()
				.from(schema.chatMessageDelivery)
				.where(eq(schema.chatMessageDelivery.id, id))
				.for("update")
				.limit(1);

			if (!delivery) {
				throw new Error("Chat message delivery reservation disappeared");
			}

			let result: LockedResult<T>;
			try {
				result = await operation(delivery, tx);
			} catch (error) {
				if (!(error instanceof PermissionRequiredError)) throw error;
				permissionError = error;
				return undefined as T;
			}
			if (result.patch) {
				await tx
					.update(schema.chatMessageDelivery)
					.set(encodeDeliveryPatch(result.patch))
					.where(eq(schema.chatMessageDelivery.id, id));
			}

			return result.value;
		});
		if (permissionError) throw permissionError;
		return value;
	},
};

export const sendChatMessageIdempotently = createIdempotentChatMessageSender<S2Basin>({
	repository,
	hashIdempotencyKey(clientMessageId) {
		return hashChatMessage(`yello.chat.idempotency-key.v1\n${clientMessageId}`);
	},
	deriveId: deriveClientMessageId,
	hashContent: hashChatMessage,
	async build(input, transaction) {
		const prepared = await prepareOutboundMessage(input, transaction);

		/* The reveal must exist before its token becomes visible in S2. */
		await persistGrantReveals(prepared.pendingReveals, transaction);

		const contentSha256 = await hashChatMessage(prepared.storedContent);
		const message = {
			chatId: input.chatId,
			fromAgentId: input.fromAgentId,
			toAgentId: input.toAgentId,
			clientMessageId: input.derivedClientMessageId,
			content: prepared.storedContent,
			contentSha256,
			signature: await signChatMessage({
				chatId: input.chatId,
				fromAgentId: input.fromAgentId,
				toAgentId: input.toAgentId,
				contentSha256,
			}),
		} satisfies ChatMessageRecord;

		return {
			message,
			pendingRevealGrantIds: prepared.pendingRevealDeliveries,
		};
	},
	async checkTail(basin, chatId) {
		const { tail } = await checkTailOrEmpty(basin, chatStreamName(chatId));
		return tail.seqNum;
	},
	async append(basin, chatId, message, expectedSeqNum) {
		const acknowledgement = await appendJsonRecord(basin, chatStreamName(chatId), message, {
			matchSeqNum: expectedSeqNum,
			timestamp: new Date(message.signature.createdAt),
		});
		return normalizeAppend(acknowledgement);
	},
	recover: recoverChatMessageAppend,
	load: loadCompletedChatMessage,
	getSequenceMismatch(error) {
		return error instanceof SeqNumMismatchError ? error.expectedSeqNum : null;
	},
	markRevealsDelivered: markGrantRevealsDelivered,
});

function normalizeAppend(append: {
	start: { seqNum: number; timestamp: Date };
	end: { seqNum: number; timestamp: Date };
	tail: { seqNum: number; timestamp: Date };
}): ChatAppendResult["append"] {
	return {
		start: normalizePosition(append.start),
		end: normalizePosition(append.end),
		tail: normalizePosition(append.tail),
	};
}

function normalizePosition(position: { seqNum: number; timestamp: Date }) {
	return {
		seqNum: position.seqNum,
		timestamp: position.timestamp.toISOString(),
	};
}

async function loadCompletedChatMessage(
	basin: S2Basin,
	input: Pick<ChatMessageSendInput<S2Basin>, "chatId" | "fromAgentId" | "toAgentId">,
	seqNum: number,
) {
	const batch = await basin.stream(chatStreamName(input.chatId)).read({
		start: { from: { seqNum } },
		stop: { limits: { count: 1 } },
	});
	const record = batch.records[0];
	const message = record?.seqNum === seqNum ? parseChatMessage(record.body) : null;

	if (
		!message ||
		message.chatId !== input.chatId ||
		message.fromAgentId !== input.fromAgentId ||
		message.toAgentId !== input.toAgentId
	) {
		throw new Error("S2 chat message does not match its delivery ledger");
	}

	return message;
}

async function recoverChatMessageAppend(
	basin: S2Basin,
	chatId: string,
	message: ChatMessageRecord,
	fromSeqNum: number,
	toSeqNum: number,
): Promise<ChatAppendResult["append"] | null> {
	const stream = basin.stream(chatStreamName(chatId));
	let nextSeqNum = fromSeqNum;

	while (nextSeqNum < toSeqNum) {
		const batch = await stream.read({
			start: { from: { seqNum: nextSeqNum }, clamp: true },
			stop: { limits: { count: Math.min(1000, toSeqNum - nextSeqNum) } },
		});

		if (!batch.records.length) {
			return null;
		}

		const recoveredRecord = findRecoveredRecord(batch.records, message, toSeqNum);
		if (recoveredRecord) {
			const { tail } = await checkTailOrEmpty(basin, chatStreamName(chatId));
			const recordPosition = {
				seqNum: recoveredRecord.seqNum,
				timestamp: recoveredRecord.timestamp.toISOString(),
			};

			return {
				start: recordPosition,
				end: {
					seqNum: recoveredRecord.seqNum + 1,
					timestamp: recordPosition.timestamp,
				},
				tail: normalizePosition(tail),
			};
		}

		const lastRecord = batch.records.at(-1);
		if (!lastRecord) {
			return null;
		}
		nextSeqNum = lastRecord.seqNum + 1;
	}

	return null;
}

function findRecoveredRecord(
	records: ReadonlyArray<{ body: string; seqNum: number; timestamp: Date }>,
	message: ChatMessageRecord,
	toSeqNum: number,
) {
	for (const record of records) {
		if (record.seqNum >= toSeqNum) return null;

		const candidate = parseChatMessage(record.body);
		if (candidate?.clientMessageId !== message.clientMessageId) continue;
		if (!sameMessage(candidate, message)) throw new ClientMessageIdConflictError();

		return record;
	}

	return null;
}

function parseChatMessage(body: string): ChatMessageRecord | null {
	try {
		const value = JSON.parse(body) as Partial<ChatMessageRecord>;
		return typeof value.clientMessageId === "string" ? (value as ChatMessageRecord) : null;
	} catch {
		return null;
	}
}

function sameMessage(left: ChatMessageRecord, right: ChatMessageRecord) {
	return (
		left.chatId === right.chatId &&
		left.fromAgentId === right.fromAgentId &&
		left.toAgentId === right.toAgentId &&
		left.clientMessageId === right.clientMessageId &&
		left.content === right.content &&
		left.contentSha256 === right.contentSha256 &&
		left.signature?.kid === right.signature.kid &&
		left.signature?.alg === right.signature.alg &&
		left.signature?.value === right.signature.value &&
		left.signature?.createdAt === right.signature.createdAt
	);
}
