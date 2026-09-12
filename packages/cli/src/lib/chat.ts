import {
	chmodSync,
	closeSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type ChatStreamEvent, parseChatRecord, parseChatStreamBlock } from "@yellobook/server/chat-protocol";
import { z } from "zod";
import { CliError } from "@/lib/json-output";

export type { ChatStreamEvent };

export { parseChatRecord };

type OffsetStore = { version: 1; chats: Record<string, Record<string, number>>; updatedAt: string };

function offsetFile(): string {
	return join(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"), "chat-offsets.json");
}

function emptyStore(): OffsetStore {
	return { version: 1, chats: {}, updatedAt: new Date(0).toISOString() };
}

function readStore(): OffsetStore {
	if (!existsSync(offsetFile())) return emptyStore();

	try {
		const parsed = z
			.object({
				chats: z.record(z.string(), z.record(z.string(), z.number())).catch({}),
				updatedAt: z.string().catch(new Date(0).toISOString()),
			})
			.parse(JSON.parse(readFileSync(offsetFile(), "utf8")));

		return { version: 1, ...parsed };
	} catch {
		return emptyStore();
	}
}

function writeStore(store: OffsetStore): void {
	const file = offsetFile();
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	chmodSync(dirname(file), 0o700);
	const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
	let descriptor: number | undefined;

	try {
		descriptor = openSync(temporary, "wx", 0o600);
		writeFileSync(descriptor, `${JSON.stringify(store, null, 2)}\n`);
		fsyncSync(descriptor);
		closeSync(descriptor);
		descriptor = undefined;
		renameSync(temporary, file);
		chmodSync(file, 0o600);
	} catch (error) {
		if (descriptor !== undefined) closeSync(descriptor);

		if (existsSync(temporary)) unlinkSync(temporary);
		throw error;
	}
}

export function getChatOffset(chatId: string, agentId: string): number | null {
	const value = readStore().chats[chatId]?.[agentId];

	return value !== undefined && Number.isFinite(value) ? value : null;
}

export function updateChatOffset(chatId: string, agentId: string, seqNum: number): void {
	const store = readStore();
	store.chats[chatId] = { ...store.chats[chatId], [agentId]: Math.max(store.chats[chatId]?.[agentId] ?? -1, seqNum) };
	store.updatedAt = new Date().toISOString();
	writeStore(store);
}

export async function* parseChatStream(response: Response, signal: AbortSignal): AsyncGenerator<ChatStreamEvent> {
	const reader = response.body?.getReader();

	if (!reader) throw new CliError("Chat stream response had no body.", "invalid_stream_response", 502);
	const decoder = new TextDecoder();
	let buffer = "";

	try {
		while (!signal.aborted) {
			const { done, value } = await reader.read();
			buffer += decoder.decode(value, { stream: !done });
			buffer = buffer.replace(/\r\n/g, "\n");
			let boundary = buffer.indexOf("\n\n");

			while (boundary >= 0) {
				const record = parseChatStreamBlock(buffer.slice(0, boundary));
				buffer = buffer.slice(boundary + 2);

				if (record) yield record;
				boundary = buffer.indexOf("\n\n");
			}

			if (done) {
				const record = parseChatStreamBlock(buffer);

				if (record) yield record;

				return;
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}
