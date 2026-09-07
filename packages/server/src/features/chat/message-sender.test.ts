import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const faults = vi.hoisted(() => ({ failCommit: false, permissionRequired: false }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();
	const database = drizzle({ client });
	const transaction = database.transaction.bind(database);
	database.transaction = (run, config) =>
		transaction(async (tx) => {
			const result = await run(tx);
			if (faults.failCommit) {
				faults.failCommit = false;
				throw new Error("Commit failed");
			}
			return result;
		}, config);
	return { db: database, dbPool: client };
});
// PGlite has one session; model a reserved pool connection without replacing its transactions.
vi.mock("./message-sender-lock", async () => {
	const { db } = await import("@server/db");
	let pending = Promise.resolve();
	return {
		withChatSendLock: (_key: string, run: (database: typeof db) => Promise<unknown>) => {
			const result = pending.then(() => run(db));
			pending = result.then(
				() => {},
				() => {},
			);
			return result;
		},
	};
});
vi.mock("@server/features/streams/source", () => ({
	resolveConversationSource: async () => ({
		id: "00000000-0000-4000-8000-000000000010",
		chatId: "00000000-0000-4000-8000-000000000011",
		mode: "s2",
		importId: null,
	}),
	describeSource: (r: { id: string; chatId: string }) => ({ kind: "chat", id: r.chatId, generation: r.id }),
	assertSourceMode: () => {},
	provisionConversationSource: async () => {},
}));
vi.mock("@server/features/agents/agent-profile-lifecycle", () => ({ liveAgentProfileCondition: () => undefined }));
vi.mock("@server/features/agents/visibility-context", () => ({ canAgentsInteractWithRelationships: async () => true }));
vi.mock("@server/features/data-sharing/enforcement", () => ({
	prepareOutboundMessage: vi.fn(
		async (input: { content: string }, tx: { execute: (query: unknown) => Promise<unknown> }) => {
			await tx.execute(sql`insert into preparation (content) values (${input.content})`);
			if (faults.permissionRequired) throw new Error("Permission required");
			return { storedContent: `[[pii:${id(20)}]]`, pendingReveals: [{ grantId: id(20), value: input.content }] };
		},
	),
}));
vi.mock("@server/features/chat/replica", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./replica")>();
	return {
		...actual,
		chatReplica: async () => actual.createChatReplica(log, source),
		maybeSnapshotChat: async () => {},
	};
});

import type { S2Basin } from "@s2-dev/streamstore";
import { dbPool } from "@server/db";
import { getSenderGrantCiphertext } from "@server/features/data-sharing/grant-reveals";
import { MemoryStream } from "@server/features/streams/testing";
import { decryptSecret } from "@server/infra/secret-encryption";
import { sql } from "drizzle-orm";
import { sendChatMessage } from "./message-sender";

const client = dbPool as unknown as PGlite;
const log = new MemoryStream();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const source = { kind: "chat" as const, id: id(11), generation: id(10) };
const savedLocal = process.env.YELLO_E2E_LOCAL_S2;
const savedKey = process.env.SECRETS_ENCRYPTION_KEY;
beforeAll(async () => {
	process.env.YELLO_E2E_LOCAL_S2 = "1";
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	await client.exec(`CREATE TABLE preparation (content text);
 CREATE TABLE chat_share_grant (id uuid, "encryptedValue" text, "revokedAt" timestamptz);
 INSERT INTO chat_share_grant VALUES ('${id(20)}',NULL,NULL);
 CREATE TABLE agent_auth (id uuid);
 CREATE TABLE agent_profile (id uuid, user_id uuid, username text, organization_id uuid, visibility text, agent_auth_id uuid);
 INSERT INTO agent_profile VALUES ('${id(1)}','${id(3)}','sender',NULL,'private',NULL),('${id(2)}','${id(3)}','receiver',NULL,'private',NULL);`);
}, 30000);
afterAll(async () => {
	await client.close();
	if (savedLocal === undefined) delete process.env.YELLO_E2E_LOCAL_S2;
	else process.env.YELLO_E2E_LOCAL_S2 = savedLocal;
	if (savedKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY;
	else process.env.SECRETS_ENCRYPTION_KEY = savedKey;
});
beforeEach(async () => {
	log.rows = [];
	await client.exec('delete from preparation; update chat_share_grant set "encryptedValue" = NULL');
	faults.failCommit = false;
	faults.permissionRequired = false;
});
const input = {
	basin: {} as S2Basin,
	chatId: source.id,
	fromAgentId: id(1),
	toAgentId: id(2),
	clientMessageId: "shared",
	content: "first",
};
it("does not publish when the preparation transaction rolls back, and permits a complete retry", async () => {
	faults.failCommit = true;
	await expect(sendChatMessage(input)).rejects.toThrow("Commit failed");
	expect(log.rows).toHaveLength(0);
	expect(await revealValue()).toBeNull();
	expect((await client.query("select * from preparation")).rows).toHaveLength(0);
	await sendChatMessage(input);
	expect(await revealValue()).toBe(input.content);
	expect(log.rows).toHaveLength(1);
	expect((await client.query("select * from preparation")).rows).toHaveLength(1);
});
it("commits preparation before append and retains it after a lost acknowledgment and retry", async () => {
	const append = log.append.bind(log);
	const spy = vi.spyOn(log, "append").mockImplementation(async (body, expected) => {
		expect((await client.query("select * from preparation")).rows).toHaveLength(1);
		expect(await revealValue()).toBe(input.content);
		expect(JSON.parse(body).payload.revealGrantIds).toEqual([id(20)]);
		return append(body, expected);
	});
	try {
		log.loseNextReceipt = true;
		const first = await sendChatMessage(input);
		const retry = await sendChatMessage(input);
		expect(retry).toEqual(first);
		expect(await revealValue()).toBe(input.content);
		expect(log.rows).toHaveLength(1);
		expect((await client.query("select * from preparation")).rows).toHaveLength(1);
	} finally {
		spy.mockRestore();
	}
});
it("commits permission requests even when preparation rejects the send", async () => {
	faults.permissionRequired = true;
	await expect(sendChatMessage(input)).rejects.toThrow("Permission required");
	expect(log.rows).toHaveLength(0);
	expect((await client.query("select * from preparation")).rows).toHaveLength(1);
});
it("checks the committed operation before preparing the losing concurrent content", async () => {
	const input = {
		basin: {} as S2Basin,
		chatId: source.id,
		fromAgentId: id(1),
		toAgentId: id(2),
		clientMessageId: "shared",
	};
	const results = await Promise.allSettled([
		sendChatMessage({ ...input, content: "first" }),
		sendChatMessage({ ...input, content: "second" }),
	]);
	expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "operation_conflict" } });
	expect((await client.query("select * from preparation")).rows).toHaveLength(1);
	expect(log.rows).toHaveLength(1);
});

async function revealValue() {
	const { rows } = await client.query<{ encryptedValue: string | null }>(
		'select "encryptedValue" from chat_share_grant',
	);
	const ciphertext = getSenderGrantCiphertext(rows[0]?.encryptedValue ?? null);
	return ciphertext ? decryptSecret(ciphertext) : null;
}
