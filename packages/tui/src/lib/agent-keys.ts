import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function keyFile() {
	return join(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"), "agent-keys.json");
}

type AgentKeyStore = {
	version: 1;
	keys: Record<string, string>;
	updatedAt: string;
};

function readStore(): AgentKeyStore {
	const file = keyFile();
	if (!existsSync(file)) {
		return { version: 1, keys: {}, updatedAt: new Date(0).toISOString() };
	}

	try {
		const parsed = JSON.parse(readFileSync(file, "utf-8")) as Partial<AgentKeyStore>;
		return {
			version: 1,
			keys: parsed.keys && typeof parsed.keys === "object" ? parsed.keys : {},
			updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
		};
	} catch {
		return { version: 1, keys: {}, updatedAt: new Date(0).toISOString() };
	}
}

function writeStore(store: AgentKeyStore) {
	const file = keyFile();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
}

export function getStoredAgentKey(agentUserId: string): string | null {
	const value = readStore().keys[agentUserId];
	return typeof value === "string" && value.length > 0 ? value : null;
}

export function storeAgentKey(agentUserId: string, key: string) {
	const store = readStore();
	store.keys[agentUserId] = key;
	store.updatedAt = new Date().toISOString();
	writeStore(store);
}

export function clearAgentKey(agentUserId: string) {
	const store = readStore();
	if (!(agentUserId in store.keys)) return;
	delete store.keys[agentUserId];
	store.updatedAt = new Date().toISOString();
	writeStore(store);
}
