import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();
	return { db: drizzle({ client }), dbPool: client };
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
			return { storedContent: input.content, pendingReveals: [] };
		},
	),
}));
vi.mock("@server/features/data-sharing/grant-reveals", () => ({ persistGrantReveals: async () => {} }));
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
import { MemoryStream } from "@server/features/streams/testing";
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
