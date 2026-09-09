import { type S2Basin, S2Error } from "@s2-dev/streamstore";
import { chatStreamName } from "@server/infra/s2";
import { parseChatRecord } from "@server/protocol/chat";
import type { DeliveryBatch, DeliveryCursor, DeliverySource } from "@server/protocol/delivery";
import { DeliveryError, sdkPosition } from "./errors";

/** S2's actual creation timestamp identifies this incarnation of the stream.
 * Never use a database UUID that survives deletion/recreation of the stream. */
async function generation(basin: S2Basin, chatId: string, signal: AbortSignal) {
	const name = chatStreamName(chatId);
	const { streams } = await basin.streams.list({ prefix: name, limit: 1 }, { signal }).catch((error: unknown) => {
		throw sourceFailure(error, chatId);
	});
	const stream = streams[0];
	if (!stream || stream.name !== name || stream.deletedAt)
		throw new DeliveryError("source_missing", "Chat stream is missing or being deleted", 410, chatId);
	return stream.createdAt.toISOString();
}

export async function describeSource(basin: S2Basin, chatId: string, signal: AbortSignal): Promise<DeliveryCursor> {
	let version: string;
	try {
		version = await generation(basin, chatId, signal);
	} catch (error) {
		if (!(error instanceof DeliveryError) || error.code !== "source_missing") throw error;
		try {
			// Like existing chat streaming, provision an empty stream without a placeholder record.
			await basin.streams.create({ stream: chatStreamName(chatId) }, { signal });
		} catch (error) {
			if (!(error instanceof S2Error && error.status === 409)) throw sourceFailure(error, chatId);
		}
		version = await generation(basin, chatId, signal);
	}
	const { tail } = await basin
		.stream(chatStreamName(chatId))
		.checkTail({ signal })
		.catch((error: unknown) => {
			throw sourceFailure(error, chatId);
		});
	await assertGeneration(basin, { chatId, generation: version }, signal);
	return { chatId, generation: version, position: String(sdkPosition(tail.seqNum, chatId)) };
}

export async function assertGeneration(basin: S2Basin, source: DeliverySource, signal: AbortSignal) {
	if ((await generation(basin, source.chatId, signal)) !== source.generation)
		throw new DeliveryError(
			"source_changed",
			"Chat stream was recreated. Inspect it before restarting delivery.",
			409,
			source.chatId,
		);
}

function incomingReference(identityId: string, chatId: string, position: number, body: string) {
	const parsed = parseChatRecord(position, body);
	if (parsed.type === "invalid")
		throw new DeliveryError("source_record_invalid", "Chat stream contains an unsupported record", 422, chatId);
	const recordChatId = parsed.type === "message" ? parsed.message.chatId : parsed.control.chatId;
	if (recordChatId !== chatId)
		throw new DeliveryError("source_record_invalid", "Record belongs to a different chat", 422, chatId);
	if (parsed.type !== "message" || parsed.message.toAgentId !== identityId) return null;
	const message = parsed.message;
	return {
		position: String(position),
		messageId: message.clientMessageId,
		fromAgentId: message.fromAgentId,
		toAgentId: message.toAgentId,
		createdAt: message.signature.createdAt,
	};
}

/** Validate saved sources at the tail. Missing saved sources must not be recreated. */
export async function validateSource(basin: S2Basin, cursor: DeliveryCursor, signal: AbortSignal) {
	await assertGeneration(basin, cursor, signal);
	const { tail } = await basin
		.stream(chatStreamName(cursor.chatId))
		.checkTail({ signal })
		.catch((error: unknown) => {
			throw sourceFailure(error, cursor.chatId);
		});
	if (sdkPosition(cursor.position, cursor.chatId) > sdkPosition(tail.seqNum, cursor.chatId))
		throw new DeliveryError("source_rewound", "Checkpoint is beyond the current stream tail", 409, cursor.chatId);
	await assertGeneration(basin, cursor, signal);
}

/** One upstream read session covers retained history and future records. */
export async function* streamSource(
	basin: S2Basin,
	identityId: string,
	cursor: DeliveryCursor,
	signal: AbortSignal,
): AsyncGenerator<DeliveryBatch> {
	await validateSource(basin, cursor, signal);
	const session = await basin
		.stream(chatStreamName(cursor.chatId))
		.readSession(
			{
				start: { from: { seqNum: sdkPosition(cursor.position, cursor.chatId) }, clamp: false },
			},
			{ signal },
		)
		.catch((error: unknown) => {
			throw sourceFailure(error, cursor.chatId);
		});
	let expected = sdkPosition(cursor.position, cursor.chatId);
	try {
		for await (const record of session) {
			if (signal.aborted) return;
			if (sdkPosition(record.seqNum, cursor.chatId) !== expected)
				throw new DeliveryError(
					"source_gap",
					"Chat history no longer contains the next expected record",
					410,
					cursor.chatId,
				);
			if (Buffer.byteLength(record.body, "utf8") > 1024 * 1024)
				throw new DeliveryError(
					"source_record_invalid",
					"Chat record exceeds the delivery size limit",
					422,
					cursor.chatId,
				);
			const reference = incomingReference(identityId, cursor.chatId, record.seqNum, record.body);
			await assertGeneration(basin, cursor, signal);
			const start = String(expected);
			expected = sdkPosition(expected + 1, cursor.chatId);
			yield {
				source: { chatId: cursor.chatId, generation: cursor.generation },
				start,
				end: String(expected),
				tail: String(expected),
				messages: reference ? [reference] : [],
			};
		}
		if (!signal.aborted)
			throw new DeliveryError(
				"source_disconnected",
				"Chat stream disconnected. Resume from saved checkpoints.",
				503,
				cursor.chatId,
			);
	} catch (error) {
		throw sourceFailure(error, cursor.chatId);
	} finally {
		await session.cancel().catch(() => {});
	}
}

function sourceFailure(error: unknown, chatId: string) {
	if (error instanceof DeliveryError)
		return new DeliveryError(error.code, error.message, error.status, error.chatId ?? chatId);
	if (error instanceof S2Error && error.status === 416)
		return new DeliveryError(
			"source_gap",
			"The saved stream position is unavailable. Inspect retained history.",
			410,
			chatId,
		);
	if (error instanceof S2Error && error.status === 404)
		return new DeliveryError("source_missing", "The chat stream disappeared", 410, chatId);
	return new DeliveryError("delivery_unavailable", "Chat source is temporarily unavailable", 503, chatId);
}
