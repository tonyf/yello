import { z } from "zod";
import { ChatMessageSchema } from "./chat";

export const Position = z
	.string()
	.regex(/^(0|[1-9][0-9]*)$/)
	.max(20)
	.refine((value) => Number.isSafeInteger(Number(value)), "unsupported_position");

export function positionNumber(value: string): number {
	Position.parse(value);
	const n = Number(value);

	if (!Number.isSafeInteger(n) || n < 0) throw new Error("unsupported_position");

	return n;
}

export const Direction = z.strictObject({ agentId: z.uuid(), streamId: z.string(), generation: z.uuid() });

export type Direction = z.infer<typeof Direction>;

export const DirectionalLayout = z.strictObject({ version: z.literal(2), directions: z.tuple([Direction, Direction]) });

export type DirectionalLayout = z.infer<typeof DirectionalLayout>;

export function newDirectionalLayout(chatId: string, a: string, b: string): DirectionalLayout {
	const direction = (agentId: string): Direction => {
		const generation = crypto.randomUUID();

		return { agentId, generation, streamId: `chats/${chatId}/${agentId}/${generation}` };
	};

	return { version: 2, directions: [direction(a), direction(b)] };
}

const Common = {
	v: z.literal(2),
	chatId: z.uuid(),
	authorAgentId: z.uuid(),
	operationId: z.uuid(),
	recordIndex: z.number().int().min(0).max(1),
};

export const Receipt = z.strictObject({
	...Common,
	type: z.literal("chat.receipt"),
	peerStreamId: z.string(),
	peerGeneration: z.uuid(),
	nextPosition: Position,
	batchId: z.string().min(1).max(256),
});

export const DirectionalRecord = z.discriminatedUnion("type", [
	z.strictObject({ ...Common, type: z.literal("chat.message"), message: ChatMessageSchema }),
	Receipt,
]);

export type DirectionalRecord = z.infer<typeof DirectionalRecord>;

export type Receipt = z.infer<typeof Receipt>;

export type PositionedRecord = {
	direction: Direction;
	position: string;
	timestamp: string;
	record: DirectionalRecord | null;
};

export { API_BODY_LIMIT_BYTES } from "./limits";

export const WriterProof = z.strictObject({ generation: z.uuid(), ownerId: z.uuid(), fencingToken: z.uuid() });

export type WriterProof = z.infer<typeof WriterProof>;

export const AppendOperation = WriterProof.extend({
	expectedPosition: Position,
	operationId: z.uuid(),
	message: z.strictObject({ content: z.string().trim().min(1).max(262144), clientMessageId: z.uuid() }).optional(),
	receipt: Receipt.omit({
		v: true,
		type: true,
		chatId: true,
		authorAgentId: true,
		operationId: true,
		recordIndex: true,
	}).optional(),
}).refine((v) => v.message || v.receipt, "Empty append");

export type AppendOperation = z.infer<typeof AppendOperation>;

export const ConversationCursor = z.strictObject({
	v: z.literal(2),
	chatId: z.uuid(),
	fromAgentId: z.uuid().nullable(),
	directions: z.array(Direction.extend({ position: Position, tail: Position })).length(2),
});

export type ConversationCursor = z.infer<typeof ConversationCursor>;

export function encodeConversationCursor(cursor: ConversationCursor): string {
	return btoa(JSON.stringify(cursor)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function decodeConversationCursor(value: string): ConversationCursor {
	if (value.length > 4096) throw new Error("invalid_cursor");

	return ConversationCursor.parse(JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/"))));
}

export const PositionedRecordSchema = z.strictObject({
	direction: Direction,
	position: Position,
	timestamp: z.iso.datetime(),
	record: DirectionalRecord.nullable(),
});

/** Decode bounded SSE frames without interpreting transport progress as receipt. */
export async function* directionalEvents(
	response: Pick<Response, "body">,
	signal: AbortSignal,
): AsyncGenerator<{ cursor: string; entry: PositionedRecord }> {
	if (!response.body) throw new Error("missing_stream_body");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	const abort = () => {
		// An already errored fetch body rejects cancel too. The read below owns
		// that error; cancellation must not create an unhandled second rejection.
		void reader.cancel().catch(() => {});
	};

	signal.addEventListener("abort", abort, { once: true });

	try {
		while (!signal.aborted) {
			const { value, done } = await reader.read();

			if (done) break;
			buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll("\r\n", "\n");

			if (buffer.length > 2_097_152) throw new Error("stream_frame_too_large");
			let end = buffer.indexOf("\n\n");

			while (end >= 0) {
				const frame = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				end = buffer.indexOf("\n\n");
				const event = parseDirectionalFrame(frame);

				if (event) yield event;
			}
		}
	} finally {
		signal.removeEventListener("abort", abort);
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

export class DirectionalStreamError extends Error {
	constructor(readonly code: string) {
		super(code);
		this.name = "DirectionalStreamError";
	}
	get retryable() {
		return this.code === "stream_failed";
	}
}

function parseDirectionalFrame(frame: string) {
	const lines = frame.split("\n");

	const event = lines
		.find((line) => line.startsWith("event:"))
		?.slice(6)
		.trim();

	if (!event || !["record", "message", "receipt", "error"].includes(event)) return null;

	const data = lines
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).trimStart())
		.join("\n");

	if (event === "error") {
		const failure = z.object({ error: z.string() }).parse(JSON.parse(data));
		throw new DirectionalStreamError(failure.error);
	}

	const cursor = lines
		.find((line) => line.startsWith("id:"))
		?.slice(3)
		.trim();

	if (!cursor) throw new Error("missing_stream_cursor");

	return { cursor, entry: PositionedRecordSchema.parse(JSON.parse(data)) };
}
