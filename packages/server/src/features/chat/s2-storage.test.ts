import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@server/db", () => ({ db: {} }));

import { legacyOperationKey, matchesRequest, operationKey, requestDigest } from "@server/features/streams/digests";
import { chunkImport } from "@server/features/streams/imports";
import { type ChatRecordV2, checksum, publicChatBody } from "@server/features/streams/records";
import { appendOperation } from "@server/features/streams/replica";
import { restoreSnapshot, writeSnapshot } from "@server/features/streams/snapshots";
import { MemoryStream } from "@server/features/streams/testing";
import type { SourceDescriptor } from "@server/protocol/streams";
import {
	hashChatMessage,
	signChatMessage,
	signConversationRecord,
	verifyChatMessage,
	verifyConversationRecord,
} from "./chat-message";
import { verifyGrantProof } from "./grant-proof";
import { importLegacyChatKeys } from "./migration";
import { createChatReplica, operationIndexKey } from "./replica";
import { decodeChatState, encodeChatState } from "./snapshots";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const source: SourceDescriptor = { kind: "chat", id: id(1), generation: id(2) };
const fromAgentId = id(3),
	toAgentId = id(4),
	grantId = id(5);
const saved = {
	local: process.env.YELLO_E2E_LOCAL_S2,
	key: process.env.SECRETS_ENCRYPTION_KEY,
	retired: process.env.CONVERSATION_DIGEST_KEYS,
};
beforeAll(() => {
	process.env.YELLO_E2E_LOCAL_S2 = "1";
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	delete process.env.CONVERSATION_DIGEST_KEYS;
});
afterAll(() => {
	for (const [key, value] of Object.entries({
		YELLO_E2E_LOCAL_S2: saved.local,
		SECRETS_ENCRYPTION_KEY: saved.key,
		CONVERSATION_DIGEST_KEYS: saved.retired,
	})) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});
async function message(key = "one", content = "Hello") {
	const contentSha256 = hashChatMessage(content);
	return {
		chatId: source.id,
		fromAgentId,
		toAgentId,
		clientMessageId: key,
		content,
		contentSha256,
		signature: await signChatMessage({ chatId: source.id, fromAgentId, toAgentId, contentSha256 }),
	};
}
async function record(key = "one", content = "Hello", grants: string[] = []): Promise<ChatRecordV2> {
	const body = {
		version: 2 as const,
		source,
		kind: "chat.message" as const,
		eventId: key,
		operation: { key: operationKey(key), ...requestDigest({ content }) },
		actor: { userId: id(6), agentId: fromAgentId, displayName: "Sender" },
		audience: { userIds: [id(6), id(7)], agentIds: [fromAgentId, toAgentId] },
		notify: { userIds: [id(7)], agentIds: [toAgentId] },
		createdAt: new Date().toISOString(),
		payload: { message: await message(key, content), revealGrantIds: grants },
	};
	return { ...body, signature: await signConversationRecord(body) };
}
function delivery(overrides: Partial<Parameters<typeof importLegacyChatKeys>[0]["deliveries"][number]> = {}) {
	return {
		id: id(9),
		chatId: source.id,
		fromAgentId,
		clientMessageKeySha256: legacyOperationKey("old").slice(7),
		requestContentSha256: hashChatMessage("original request"),
		message: null,
		pendingRevealGrantIds: [],
		expectedSeqNum: null,
		append: null,
		createdAt: new Date(),
		completedAt: null,
		...overrides,
	};
}
const grant = { id: grantId, chatId: source.id, fromAgentId, toAgentId };

describe("canonical S2 chat storage", () => {
	it("verifies the entire envelope and detects changed audience or grant proof", async () => {
		const event = await record();
		expect(await verifyConversationRecord(event)).toBe(true);
		expect(
			await verifyConversationRecord({ ...event, notify: { ...event.notify, agentIds: [] } } as typeof event),
		).toBe(false);
		expect(await verifyChatMessage({ ...event.payload.message, content: "changed" })).toBe(false);
	});
	it("finds one original receipt after a lost append acknowledgment and restart", async () => {
		const log = new MemoryStream();
		const event = await record();
		const send = () =>
			appendOperation({
				replica: createChatReplica(log, source),
				lookup: (s) => s.operations.get(operationIndexKey(fromAgentId, event.operation.key)),
				matches: (r) => matchesRequest(r, { content: "Hello" }),
				prepare: async () => JSON.stringify(event),
			});
		log.loseNextReceipt = true;
		const receipt = await send();
		expect(await send()).toEqual(receipt);
		expect(log.rows).toHaveLength(1);
	});
	it("does not authorize an orphaned grant with no committed message", async () => {
		expect(await verifyGrantProof(createChatReplica(new MemoryStream(), source), source, grant)).toBeNull();
	});
	it("authorizes a committed, signed, explicitly referenced grant", async () => {
		const log = new MemoryStream();
		await log.append(JSON.stringify(await record("grant", `[[pii:${grantId}]]`, [grantId])), "0");
		expect(await verifyGrantProof(createChatReplica(log, source), source, grant)).toBe("v2");
		expect(
			await verifyGrantProof(createChatReplica(log, source), source, { ...grant, toAgentId: id(10) }),
		).toBeNull();
	});
	it("rejects a forged envelope proof and a token omitted from explicit proof", async () => {
		const log = new MemoryStream();
		const event = await record("grant", `[[pii:${grantId}]]`, []);
		await log.append(JSON.stringify(event), "0");
		expect(await verifyGrantProof(createChatReplica(log, source), source, grant)).toBeNull();
		event.payload.revealGrantIds = [grantId];
		log.rows[0]!.body = JSON.stringify(event);
		const replica = createChatReplica(log, source);
		await expect(verifyGrantProof(replica, source, grant)).rejects.toMatchObject({ code: "stream_format_error" });
		expect(replica.nextSeqNum).toBe("0");
		await expect(publicChatBody(source, log.rows[0]!)).rejects.toMatchObject({ code: "stream_format_error" });
	});
	it("restores full operation and grant indexes from a snapshot and replays later writes", async () => {
		const log = new MemoryStream();
		await log.append(JSON.stringify(await record("a", `[[pii:${grantId}]]`, [grantId])), "0");
		const replica = createChatReplica(log, source);
		await replica.fresh();
		const hint = await writeSnapshot({ replica, source, encode: encodeChatState });
		await log.append(JSON.stringify(await record("b")), "2");
		const restored = await restoreSnapshot({ backend: log, source, hint, decode: decodeChatState });
		expect(restored?.from).toBe("2");
		expect(restored?.state.latestVisibleSeqNum).toBe("0");
		const recovered = createChatReplica(log, source, restored?.state, restored?.from);
		await recovered.fresh();
		expect(recovered.inspect((s) => s.operations.size)).toBe(2);
		expect(recovered.inspect((s) => s.latestVisibleSeqNum)).toBe("2");
		expect(await verifyGrantProof(recovered, source, grant)).toBe("v2");
	});
	it("falls back on corrupt or cross-generation snapshot hints", async () => {
		const log = new MemoryStream();
		const replica = createChatReplica(log, source);
		const hint = await writeSnapshot({ replica, source, encode: encodeChatState });
		expect(
			await restoreSnapshot({
				backend: log,
				source: { ...source, generation: id(99) },
				hint,
				decode: decodeChatState,
			}),
		).toBeNull();
		const stored = JSON.parse(log.rows[0]!.body);
		stored.state.operations.push(["bad", {}]);
		log.rows[0]!.body = JSON.stringify(stored);
		expect(await restoreSnapshot({ backend: log, source, hint, decode: decodeChatState })).toBeNull();
	});
	it("hides snapshots and import metadata from public chat history", async () => {
		const log = new MemoryStream();
		await writeSnapshot({ replica: createChatReplica(log, source), source, encode: encodeChatState });
		const replica = createChatReplica(log, source);
		await replica.fresh();
		expect(replica.inspect((s) => s.latestVisibleSeqNum)).toBeNull();
		const body = await publicChatBody(source, log.rows[0]!);
		expect(JSON.parse(body).event).toBe("stream.checkpoint");
		expect(body).not.toContain("operations");
	});
	it("imports legacy committed and pending receipts, and keeps uncommitted reservations", async () => {
		const log = new MemoryStream();
		const legacy = await message("legacy");
		const receipt = await log.append(JSON.stringify(legacy), "0");
		const pending = delivery({ message: legacy, expectedSeqNum: 0 });
		const empty = delivery({ id: id(11), clientMessageKeySha256: legacyOperationKey("reserved").slice(7) });
		log.loseNextReceipt = true;
		const run = () =>
			importLegacyChatKeys({
				replica: createChatReplica(log, source),
				source,
				importId: id(12),
				deliveries: [pending, empty],
			});
		const result = await run();
		const visible = createChatReplica(log, source);
		await visible.fresh();
		expect(visible.inspect((s) => s.latestVisibleSeqNum)).toBe("0");
		const length = log.rows.length;
		expect(await run()).toEqual(result);
		expect(log.rows).toHaveLength(length);
		const replica = createChatReplica(log, source);
		await replica.fresh();
		expect(
			replica.inspect((s) => s.operations.get(operationIndexKey(fromAgentId, legacyOperationKey("old")))?.seqNum),
		).toBe(receipt.seqNum);
		const reservation = replica.inspect((s) =>
			s.reservations.get(operationIndexKey(fromAgentId, legacyOperationKey("reserved"))),
		);
		expect(matchesRequest(reservation!, {}, "original request")).toBe(true);
		expect(matchesRequest(reservation!, {}, "changed")).toBe(false);
	});
	it("recovers a committed legacy reveal whose PostgreSQL delivery flag was never written", async () => {
		const log = new MemoryStream();
		const legacy = await message("pending-reveal", `[[pii:${grantId}]]`);
		await log.append(JSON.stringify(legacy), "0");
		const replica = createChatReplica(log, source);
		expect(await verifyGrantProof(replica, source, grant)).toBe("legacy");
		await importLegacyChatKeys({
			replica,
			source,
			importId: id(12),
			deliveries: [delivery({ message: legacy, pendingRevealGrantIds: [grantId], expectedSeqNum: 0 })],
		});
		expect(await verifyGrantProof(replica, source, grant)).toBe("import");
		const hint = await writeSnapshot({ replica, source, encode: encodeChatState });
		const restored = await restoreSnapshot({ backend: log, source, hint, decode: decodeChatState });
		expect(
			await verifyGrantProof(createChatReplica(log, source, restored?.state, restored?.from), source, grant),
		).toBe("import");
	});
	it("rejects a legacy ledger receipt aimed at another sender", async () => {
		const log = new MemoryStream();
		const legacy = await message();
		await log.append(JSON.stringify(legacy), "0");
		await expect(
			importLegacyChatKeys({
				replica: createChatReplica(log, source),
				source,
				importId: id(12),
				deliveries: [delivery({ fromAgentId: id(99), message: legacy })],
			}),
		).rejects.toThrow("verification");
	});
	it("does not expose a partial import before its checksum-verified commit", async () => {
		const log = new MemoryStream();
		const fields = { version: 2, source, importId: id(12), createdAt: new Date().toISOString() };
		await log.append(JSON.stringify({ ...fields, kind: "stream.migration.barrier" }), "0");
		await log.append(JSON.stringify({ ...fields, kind: "stream.import.part", part: 0, operations: [] }), "1");
		const replica = createChatReplica(log, source);
		await replica.fresh();
		expect(replica.inspect((s) => s.completedImports.size)).toBe(0);
		await log.append(
			JSON.stringify({ ...fields, kind: "stream.import.commit", parts: 1, checksum: checksum(["wrong"]) }),
			"2",
		);
		await expect(replica.fresh()).rejects.toMatchObject({ code: "stream_format_error" });
		expect(replica.nextSeqNum).toBe("2");
	});
	it("bounds migration parts by bytes", () => {
		expect(chunkImport(["aaaa", "bbbb", "cccc"], 16)).toHaveLength(2);
		expect(() => chunkImport(["far too big"], 5)).toThrow("limit");
	});
	it("keeps retries verifiable when digest keys rotate", () => {
		const oldKey = process.env.SECRETS_ENCRYPTION_KEY!;
		const digest = requestDigest({ content: "private" });
		process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64url");
		try {
			expect(() => matchesRequest(digest, { content: "private" })).toThrow("retired");
			process.env.CONVERSATION_DIGEST_KEYS = JSON.stringify({ [digest.digestKeyId]: oldKey });
			expect(matchesRequest(digest, { content: "private" })).toBe(true);
			expect(matchesRequest(digest, { content: "changed" })).toBe(false);
		} finally {
			process.env.SECRETS_ENCRYPTION_KEY = oldKey;
			delete process.env.CONVERSATION_DIGEST_KEYS;
		}
	});
});
