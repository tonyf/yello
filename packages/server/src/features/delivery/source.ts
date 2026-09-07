import { type S2Basin, S2Error } from "@s2-dev/streamstore";
import { chatStreamName } from "@server/infra/s2";
import { parseChatRecord } from "@server/protocol/chat";
import type { DeliveryBatch, DeliveryCursor, DeliverySource } from "@server/protocol/delivery";
import { DeliveryError, sdkPosition } from "./errors";

/** S2's actual creation timestamp identifies this incarnation of the stream.
 * Never use a database UUID that survives deletion/recreation of the stream. */
async function generation(basin: S2Basin, chatId: string, signal: AbortSignal) {
	const name = chatStreamName(chatId);
	const { streams } = await basin.streams.list({ prefix: name, limit: 1 }, { signal });
	const stream = streams[0];
	if (!stream || stream.name !== name || stream.deletedAt)
		throw new DeliveryError("source_missing", "Chat stream is missing or being deleted", 410);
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
			if (!(error instanceof S2Error) || error.status !== 409) throw error;
		}
		version = await generation(basin, chatId, signal);
	}
	const { tail } = await basin.stream(chatStreamName(chatId)).checkTail({ signal });
	await assertGeneration(basin, { chatId, generation: version }, signal);
	return { chatId, generation: version, position: String(sdkPosition(tail.seqNum)) };
}

async function assertGeneration(basin: S2Basin, source: DeliverySource, signal: AbortSignal) {
	if ((await generation(basin, source.chatId, signal)) !== source.generation)
		throw new DeliveryError(
			"source_changed",
			"Chat stream was recreated; inspect it before restarting delivery",
			409,
		);
}

export async function readSource(
	basin: S2Basin,
	identityId: string,
	cursor: DeliveryCursor,
	signal: AbortSignal,
): Promise<DeliveryBatch> {
	await assertGeneration(basin, cursor, signal);
	const source = { chatId: cursor.chatId, generation: cursor.generation };
	const stream = basin.stream(chatStreamName(cursor.chatId));
	const start = sdkPosition(cursor.position);
	const { tail } = await stream.checkTail({ signal });
	const tailPosition = sdkPosition(tail.seqNum);
	if (start > tailPosition)
		throw new DeliveryError("source_rewound", "Checkpoint is beyond the current stream tail", 409);
	const result: DeliveryBatch = {
		source,
		start: cursor.position,
		end: cursor.position,
		tail: String(tailPosition),
		messages: [],
	};
	if (start === tailPosition) return result;
	const batch = await stream.read(
		{
			start: { from: { seqNum: start }, clamp: false },
			stop: { limits: { count: 32, bytes: 1024 * 1024 }, waitSecs: 0 },
		},
		{ signal },
	);
	let expected = start;
	for (const record of batch.records) {
		if (sdkPosition(record.seqNum) !== expected)
			throw new DeliveryError("source_gap", "Chat history no longer contains the next expected record", 410);
		expected = sdkPosition(expected + 1);
		const message = incomingReference(identityId, cursor.chatId, record.seqNum, record.body);
		if (message) result.messages.push(message);
	}
	if (expected === start) throw new DeliveryError("source_gap", "Expected chat records are no longer available", 410);
	await assertGeneration(basin, source, signal);
	result.end = String(expected);
	result.tail = String(Math.max(tailPosition, sdkPosition(batch.tail?.seqNum ?? expected)));
	return result;
}

function incomingReference(identityId: string, chatId: string, position: number, body: string) {
	const parsed = parseChatRecord(position, body);
	if (parsed.type === "invalid")
		throw new DeliveryError("source_record_invalid", "Chat stream contains an unsupported record", 422);
	const recordChatId = parsed.type === "message" ? parsed.message.chatId : parsed.control.chatId;
	if (recordChatId !== chatId)
		throw new DeliveryError("source_record_invalid", "Record belongs to a different chat", 422);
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
