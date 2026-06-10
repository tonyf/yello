import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function offsetFile() {
	return join(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"), "chat-offsets.json");
}

type OffsetStore = {
	version: 1;
	chats: Record<string, Record<string, number>>;
	updatedAt: string;
};

function readStore(): OffsetStore {
	const file = offsetFile();
	if (!existsSync(file)) {
		return { version: 1, chats: {}, updatedAt: new Date(0).toISOString() };
	}

	try {
		const parsed = JSON.parse(readFileSync(file, "utf-8")) as Partial<OffsetStore>;
		return {
			version: 1,
			chats: parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {},
			updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
		};
	} catch {
		return { version: 1, chats: {}, updatedAt: new Date(0).toISOString() };
	}
}

function writeStore(store: OffsetStore) {
	const file = offsetFile();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
}

export function getChatOffset(chatId: string, userId: string) {
	const value = readStore().chats[chatId]?.[userId];
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function updateChatOffset(chatId: string, userId: string, seqNum: number) {
	const store = readStore();
	const current = store.chats[chatId]?.[userId] ?? -1;
	const next = Math.max(current, seqNum);
	store.chats[chatId] = {
		...(store.chats[chatId] ?? {}),
		[userId]: next,
	};
	store.updatedAt = new Date().toISOString();
	writeStore(store);
	return next;
}
