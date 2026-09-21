import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { S2Error, type AppendInput, type ReadRecord } from "@s2-dev/streamstore";
import type { AuthType } from "@server/features/auth/middleware";
import { captureServerUsage } from "@server/infra/server-usage";
import { REDACTION_LABELS } from "@yellobook/privacy";
import { createPiiReport } from "@yellobook/privacy/detect";
import { PII_CATEGORIES, piiModesForCategory } from "@yellobook/privacy/policy";
import type { CheckResponse, Customer } from "autumn-js";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const history = vi.hoisted(() => ({
	records: new Map<string, ReadRecord[]>(),
	create: vi.fn(),
	append: vi.fn(),
	tail: vi.fn(),
	read: vi.fn(),
}));

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

vi.mock("@server/infra/s2", () => ({
	getS2Basin: () => ({
		streams: { create: history.create },
		stream: (name: string) => ({
			append: (input: AppendInput, options: unknown) => history.append(name, input, options),
			checkTail: (options: unknown) => history.tail(name, options),
			read: (input: unknown, options: unknown) => history.read(name, input, options),
		}),
	}),
}));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

import { db, dbPool } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as s from "@server/db/schema";
import { autumn } from "@server/features/billing";
import { OutboundSendRejected, prepareRuleCheckedMessage } from "@server/features/communication-rules/enforcement";
import * as ruleHistory from "@server/features/communication-rules/history";
import {
	appendRuleEvaluation,
	ruleHistoryStream,
	RuleEvaluationEvent,
} from "@server/features/communication-rules/history";
import { loadRuleSet, saveRuleSet } from "@server/features/communication-rules/store";
import { prepareOutboundMessage } from "@server/features/data-sharing/enforcement";
import { addDataSharingListener, type DataSharingInvalidation } from "@server/features/data-sharing/events";
import { hashPiiValue } from "@server/features/data-sharing/pii";
import { resetRateLimitMemory } from "@server/infra/rate-limit";
import { encryptSecret, resetSecretEncryptionKeyCache } from "@server/infra/secret-encryption";
import type { OutboundRule } from "@server/protocol/outbound-rules";
import outboundRules from "./outbound-rules";

const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

const peerOwner = "10000000-0000-4000-8000-000000000002";

const sender = "20000000-0000-4000-8000-000000000001";

const peer = "20000000-0000-4000-8000-000000000002";

const sibling = "20000000-0000-4000-8000-000000000003";

const chat = "30000000-0000-4000-8000-000000000001";

const runtimeId = (id: string) => id.replace(/^2/, "4");

const rule: OutboundRule = {
	id: "50000000-0000-4000-8000-000000000001",
	title: "Pricing",
	instruction: "Do not offer discounts.",
	enabled: true,
};

let providerOutcome = "complies";

let providerHook: (() => Promise<void>) | undefined;

const providerCalls: Array<{
	state: { message: { recipientVisibleText: string } };
	questions: Record<string, unknown>;
}> = [];

function historyRecords() {
	return history.records.get(ruleHistoryStream(chat, sender)) ?? [];
}

function historyEvents() {
	return historyRecords().map((record) => RuleEvaluationEvent.parse(JSON.parse(record.body)));
}

function resetHistory() {
	history.records.clear();
	history.create.mockReset().mockImplementation(async ({ stream }: { stream: string }) => {
		if (history.records.has(stream)) throw new S2Error({ message: "Exists", status: 409 });
		history.records.set(stream, []);
	});
	history.append.mockReset().mockImplementation(async (name: string, input: AppendInput) => {
		const records = history.records.get(name);

		if (!records) throw new S2Error({ message: "Missing stream", status: 404 });
		const start = records.length;

		for (const record of input.records) {
			records.push({ seqNum: records.length, body: String(record.body), headers: [], timestamp: new Date() });
		}

		return { start: { seqNum: start }, end: { seqNum: records.length } };
	});
	history.tail
		.mockReset()
		.mockImplementation(async (name: string) => ({ tail: { seqNum: history.records.get(name)?.length ?? 0 } }));
	history.read
		.mockReset()
		.mockImplementation(
			async (name: string, input: { start: { from: { seqNum: number } }; stop: { limits: { count: number } } }) => ({
				records:
					history.records
						.get(name)
						?.slice(input.start.from.seqNum, input.start.from.seqNum + input.stop.limits.count) ?? [],
			}),
		);
}

async function request(
	suffix = "",
	input: {
		userId?: string | null;
		agentId?: string;
		senderId?: string;
		method?: string;
		body?: unknown;
		capability?: string;
		activeOrganizationId?: string;
	} = {},
) {
	let body = input.body;

	if (
		input.agentId &&
		body &&
		typeof body === "object" &&
		"content" in body &&
		typeof body.content === "string" &&
		!("pii" in body)
	)
		body = { ...body, pii: await createPiiReport(body.content.trim(), []) };

	const userId = input.userId === undefined ? owner : input.userId;

	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			const user = userId ? { id: userId, name: "Owner", email: "owner@example.test" } : null;
			c.set("user", user);
			c.set("agent", null);
			c.set("activeOrganizationId", input.activeOrganizationId ?? null);
			c.set(
				"agentSession",
				input.agentId
					? ({
							user,
							userId,
							agent: {
								id: runtimeId(input.agentId),
								capabilityGrants: [
									{ capability: input.capability ?? "chats:read", status: "active" },
									{ capability: "chats:send", status: "active" },
								],
							},
						} as unknown as NonNullable<AuthType["agentSession"]>)
					: null,
			);
			await next();
		})
		.route("/chats", outboundRules)
		.request(`/chats/${chat}/outbound-rules/${input.senderId ?? sender}${suffix}`, {
			method: input.method ?? "GET",
			headers: { "content-type": "application/json" },
			body: input.body === undefined ? undefined : JSON.stringify(body),
		});
}

async function save(rules = [rule], expectedRevision = 0) {
	const response = await request("", { method: "PUT", body: { rules, expectedRevision } });
	expect(response.status).toBe(200);

	return response.json();
}

async function send(content = "Candidate message", organizationId: string | null = null) {
	return prepareRuleCheckedMessage({
		chatId: chat,
		fromAgentId: sender,
		toAgentId: peer,
		ownerId: owner,
		organizationId,
		operationId: crypto.randomUUID(),
		content,
		pii: await createPiiReport(content, []),
	});
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30000);

afterAll(() => client.close());

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	resetSecretEncryptionKeyCache();
});

beforeEach(async () => {
	vi.mocked(captureServerUsage).mockClear();
	resetHistory();
	resetRateLimitMemory();
	vi.stubEnv("TYPESAFE_API_KEY", "synthetic-test-key");
	vi.stubEnv("AUTUMN_SECRET_KEY", "");
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64url"));
	providerOutcome = "complies";
	providerHook = undefined;
	providerCalls.length = 0;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url, init) => {
			const body = JSON.parse(String(init.body));
			providerCalls.push(body);
			await providerHook?.();

			return Response.json({
				model: "jev-test",
				usage: { input_tokens: 10, output_tokens: 5 },
				answers: Object.fromEntries(
					Object.keys(body.questions).map((id) => [
						id,
						{
							type: "choice",
							choice: providerOutcome,
							confidence: 0.95,
							probabilities: {
								complies: providerOutcome === "complies" ? 0.98 : 0.01,
								violates: providerOutcome === "violates" ? 0.98 : 0.01,
								insufficient_context: providerOutcome === "insufficient_context" ? 0.98 : 0.01,
							},
						},
					]),
				),
			});
		}),
	);
	await db.delete(s.user);
	const now = new Date();
	await db.insert(s.user).values(
		[owner, peerOwner].map((id, i) => ({
			id,
			name: `Owner ${i}`,
			username: `owner${i}`,
			email: `${i}@example.test`,
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.insert(s.agentHost).values({ id: "rule-host", createdAt: now, updatedAt: now }).onConflictDoNothing();
	const agents = [sender, peer, sibling];
	await db.insert(s.agentAuth).values(
		agents.map((id) => ({
			id: runtimeId(id),
			userId: owner,
			name: "Agent",
			hostId: "rule-host",
			publicKey: "test",
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.insert(s.agentProfile).values(
		agents.map((id, i) => ({
			id,
			name: `Agent ${i}`,
			username: `agent${i}`,
			userId: owner,
			agentAuthId: runtimeId(id),
			visibility: "private" as const,
			kind: "persistent" as const,
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.insert(s.chat).values({ id: chat, agentAId: sender, agentBId: peer });
});

describe("directional outbound rules", () => {
	it("allows owners to author rules whenever the provider is configured", async () => {
		expect(await (await request()).json()).toMatchObject({ authoringAvailable: true });
		expect(await save()).toMatchObject({ authoringAvailable: true, revision: 1, rules: [rule] });
		providerOutcome = "violates";
		await expect(send()).rejects.toMatchObject({ body: { error: "outbound_rule_rejected" } });
	});

	it("limits private rules and mutation to the sender and owner", async () => {
		expect((await request()).status).toBe(200);
		expect((await request("", { agentId: sender })).status).toBe(200);
		expect((await request("", { agentId: peer })).status).toBe(404);
		expect((await request("", { agentId: sibling })).status).toBe(404);
		expect((await request("", { userId: peerOwner })).status).toBe(404);
		expect((await request("", { userId: null })).status).toBe(401);
		expect(
			(await request("", { agentId: sender, method: "PUT", body: { expectedRevision: 0, rules: [rule] } })).status,
		).toBe(401);
		expect(
			(
				await request("/evaluate", {
					agentId: sender,
					method: "POST",
					body: { content: "hello", draftRules: [], expectedRevision: 0 },
				})
			).status,
		).toBe(403);
		expect((await request("/rejections", { agentId: sender })).status).toBe(401);
	});

	it("preserves revisions, rejects concurrent stale saves, and keeps directions independent", async () => {
		const saved = await save();
		expect(saved.revision).toBe(1);
		expect((await (await request("", { senderId: peer })).json()).rules).toEqual([]);

		const writes = await Promise.all(
			[saveRuleSet(chat, sender, owner, 1, []), saveRuleSet(chat, sender, owner, 1, [rule])].map((p) =>
				p.then(
					() => "saved",
					() => "conflict",
				),
			),
		);

		expect(writes.sort()).toEqual(["conflict", "saved"]);
		expect((await loadRuleSet(chat, sender))?.revision).toBe(2);
	});

	it("blocks sends without provider configuration but permits individual deactivation and clearing", async () => {
		const second = { ...rule, id: crypto.randomUUID(), title: "Second rule" };
		await save([rule, second]);
		vi.stubEnv("TYPESAFE_API_KEY", "");
		expect(await (await request()).json()).toMatchObject({ authoringAvailable: false });
		await expect(send()).rejects.toMatchObject({ body: { error: "outbound_rule_validation_unavailable" } });
		expect(providerCalls).toHaveLength(0);
		expect(
			(
				await request("", {
					method: "PUT",
					body: {
						expectedRevision: 1,
						rules: [{ ...rule, instruction: "Rewritten active rule" }, second],
					},
				})
			).status,
		).toBe(503);
		await save([{ ...rule, enabled: false }, second], 1);
		expect((await request("", { method: "PUT", body: { expectedRevision: 2, rules: [rule, second] } })).status).toBe(
			503,
		);
		await save([], 2);
		await expect(send()).resolves.toHaveProperty("storedContent");
	});

	it("tests human drafts directly without a PII report, saving or sharing requests", async () => {
		await db
			.insert(s.chatPolicy)
			.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { email: "ask" } }) });

		const response = await request("/evaluate", {
			method: "POST",
			body: {
				content: "Email private@example.test",
				draftRules: [rule],
				expectedRevision: 0,
			},
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ outcome: "allowed", saved: false });
		expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(0);
		expect(await db.select().from(s.chatOutboundRuleSet)).toHaveLength(0);
		expect(providerCalls).toHaveLength(1);
		expect(providerCalls[0].state.message.recipientVisibleText).toBe("Email private@example.test");
	});

	it("checks agent previews against sharing policy before remote rule evaluation", async () => {
		await save();
		await db.insert(s.chatPolicy).values({
			chatId: chat,
			senderAgentId: sender,
			policy: toJsonb({ pii: { email: "ask" } }),
		});

		const response = await request("/evaluate", {
			agentId: sender,
			method: "POST",
			body: { content: "Email private@example.test" },
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ outcome: "sharing_required", saved: true });
		expect(providerCalls).toHaveLength(0);
		expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(0);
	});

	it("evaluates the redacted recipient view and stores no rejected text", async () => {
		await save();
		providerOutcome = "violates";
		await expect(send("A discount for private@example.test")).rejects.toBeInstanceOf(OutboundSendRejected);
		expect(providerCalls[0].state.message.recipientVisibleText).toBe("A discount for [redacted email]");
		const audit = historyEvents();
		expect(audit).toHaveLength(1);
		expect(audit[0].outcome).toBe("rejected");
		expect(JSON.stringify(audit)).not.toContain("private@example.test");
		expect(JSON.stringify(audit)).not.toContain("A discount for");
		const history = await request("/rejections");
		expect((await history.json()).data[0]).toMatchObject({ policyRevision: 1, outcome: "rejected" });
		expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
			{
				event: "outbound_check_completed",
				outcome: "blocked",
			},
			{ userId: owner, agentId: sender },
		);
	});

	it("expands approved tokens without releasing or persisting a reveal on rejection", async () => {
		await save();
		providerOutcome = "violates";
		await db
			.insert(s.chatPolicy)
			.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { email: "ask" } }) });
		const id = crypto.randomUUID();
		await db.insert(s.chatShareGrant).values({
			id,
			chatId: chat,
			fromAgentId: sender,
			toAgentId: peer,
			category: "email",
			valueHash: await hashPiiValue("email", "private@example.test"),
			encryptedValue: `pending:${await encryptSecret("private@example.test")}`,
		});
		await expect(send(`Email [[pii:${id}]]`)).rejects.toBeInstanceOf(OutboundSendRejected);
		expect(providerCalls[0].state.message.recipientVisibleText).toBe("Email private@example.test");
		expect((await db.select().from(s.chatShareGrant))[0].encryptedValue).toMatch(/^pending:/);
		await db.update(s.chatShareGrant).set({ encryptedValue: null }).where(eq(s.chatShareGrant.id, id));
		await expect(send("Email private@example.test")).rejects.toBeInstanceOf(OutboundSendRejected);
		expect((await db.select().from(s.chatShareGrant))[0].encryptedValue).toBeNull();
	});

	it("preserves grant handling when the local model labels a reveal identifier as secret", async () => {
		const id = "9ae4f378-3fb3-414a-86b5-612345670001";
		const content = `Email [[pii:${id}]]`;
		const pii = await createPiiReport(content, [{ category: "secret", start: 12, end: 48 }]);
		await db
			.insert(s.chatPolicy)
			.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { email: "ask" } }) });
		await db.insert(s.chatShareGrant).values({
			id,
			chatId: chat,
			fromAgentId: sender,
			toAgentId: peer,
			category: "email",
			valueHash: await hashPiiValue("email", "private@example.test"),
			encryptedValue: await encryptSecret("private@example.test"),
		});

		const prepare = () =>
			prepareOutboundMessage({
				chatId: chat,
				fromAgentId: sender,
				toAgentId: peer,
				content,
				pii,
				includeEvaluationContent: true,
			});

		expect(await prepare()).toMatchObject({
			storedContent: content,
			evaluationContent: "Email private@example.test",
		});
		await db.update(s.chatShareGrant).set({ revokedAt: new Date() }).where(eq(s.chatShareGrant.id, id));
		expect((await prepare()).evaluationContent).not.toContain("private@example.test");
		expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(0);
	});

	it("does not expand revoked or cross-direction tokens", async () => {
		await save();
		const id = crypto.randomUUID();
		await db.insert(s.chatShareGrant).values({
			id,
			chatId: chat,
			fromAgentId: peer,
			toAgentId: sender,
			category: "email",
			valueHash: "hash",
			encryptedValue: await encryptSecret("private@example.test"),
		});
		await send(`Email [[pii:${id}]]`);
		expect(providerCalls[0].state.message.recipientVisibleText).not.toContain("private@example.test");
		await db
			.update(s.chatShareGrant)
			.set({ fromAgentId: sender, toAgentId: peer, revokedAt: new Date() })
			.where(eq(s.chatShareGrant.id, id));
		await send(`Email [[pii:${id}]]`);
		expect(providerCalls[1].state.message.recipientVisibleText).not.toContain("private@example.test");
	});

	it("captures a semantic revision but rechecks PII content after the provider wait", async () => {
		await save();
		providerHook = async () => {
			await saveRuleSet(chat, sender, owner, 1, []);
		};

		await send();
		expect(historyEvents()[0]).toMatchObject({ policyRevision: 1, rules: [rule] });
		await save([rule], 2);
		providerHook = async () => {
			await db
				.insert(s.chatPolicy)
				.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { email: "allow" } }) });
		};

		await expect(send("Email private@example.test")).rejects.toMatchObject({
			body: { error: "outbound_rule_validation_unavailable", mutation: "none" },
		});
	});

	it.each(["redact", "deny", "ask"] as const)(
		"blocks a send when sharing changes from allow to %s during the history wait",
		async (mode) => {
			await save();
			await db
				.insert(s.chatPolicy)
				.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { email: "allow" } }) });
			// Complete the append transaction before editing: PGlite has only one connection.
			// Keep the history promise pending until the policy edit has committed.
			const append = ruleHistory.appendRuleEvaluation;
			vi.spyOn(ruleHistory, "appendRuleEvaluation").mockImplementationOnce(async (...args) => {
				await append(...args);
				await db
					.update(s.chatPolicy)
					.set({ policy: toJsonb({ pii: { email: mode } }) })
					.where(eq(s.chatPolicy.chatId, chat));
			});

			await expect(send("Email private@example.test")).rejects.toMatchObject(
				mode === "deny"
					? { name: "PermissionDeniedError" }
					: { body: { error: "outbound_rule_validation_unavailable", mutation: "none" } },
			);
			expect(providerCalls[0].state.message.recipientVisibleText).toBe("Email private@example.test");
			expect(history.append).toHaveBeenCalledOnce();
			expect(historyEvents()).toEqual([expect.objectContaining({ outcome: "allowed" })]);
			expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(0);
		},
	);

	it("fails closed when the provider is unconfigured and publishes only sender-scoped invalidations", async () => {
		await save();
		const changes: DataSharingInvalidation[] = [];
		const listener = addDataSharingListener((change) => changes.push(change));
		vi.stubEnv("TYPESAFE_API_KEY", "");

		try {
			await expect(send()).rejects.toMatchObject({
				body: { error: "outbound_rule_validation_unavailable", retryable: false },
			});
		} finally {
			listener.remove();
		}

		expect(changes).toEqual([{ chatId: chat, senderAgentId: sender, kind: "outbound_rejections" }]);
	});

	it("paginates S2 events without dropping equal timestamps or including later appends", async () => {
		await save();
		providerOutcome = "violates";
		await expect(send()).rejects.toBeInstanceOf(OutboundSendRejected);
		const original = historyRecords()[0];

		for (let index = 1; index < 53; index++)
			historyRecords().push({
				...original,
				seqNum: index,
				body: JSON.stringify({ ...historyEvents()[0], id: crypto.randomUUID() }),
			});

		const first = await (await request("/rejections")).json();
		expect(first.data).toHaveLength(50);
		await expect(send()).rejects.toBeInstanceOf(OutboundSendRejected);
		const second = await (await request(`/rejections?cursor=${first.nextCursor}`)).json();
		expect(second.data).toHaveLength(3);
		expect(second.nextCursor).toBeNull();
		expect(new Set([...first.data, ...second.data].map((entry: { id: string }) => entry.id)).size).toBe(53);
		expect((await request("/rejections?cursor=malformed")).status).toBe(400);

		const wrongStream = Buffer.from(JSON.stringify({ stream: ruleHistoryStream(chat, peer), before: "3" })).toString(
			"base64url",
		);

		expect((await request(`/rejections?cursor=${wrongStream}`)).status).toBe(400);

		const beyondTail = Buffer.from(
			JSON.stringify({ stream: ruleHistoryStream(chat, sender), before: "999" }),
		).toString("base64url");

		expect((await request(`/rejections?cursor=${beyondTail}`)).status).toBe(400);
	});

	it("fails closed on an uncertain audit append without appending the event again", async () => {
		await save();
		const append = history.append.getMockImplementation()!;
		history.append.mockImplementationOnce(async (...args) => {
			await append(...args);
			throw new Error("Append acknowledgment lost");
		});
		await expect(send()).rejects.toMatchObject({
			body: { error: "outbound_rule_validation_unavailable", mutation: "none" },
		});
		expect(providerCalls).toHaveLength(1);
		expect(history.append).toHaveBeenCalledOnce();
		expect(historyEvents()).toHaveLength(1);
		expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
			{
				event: "outbound_check_completed",
				outcome: "allowed",
			},
			{ userId: owner, agentId: sender },
		);
	});

	it("retains old events and their rule snapshots after rules are edited", async () => {
		await save();
		providerOutcome = "violates";
		await expect(send()).rejects.toBeInstanceOf(OutboundSendRejected);
		const oldEvent = { ...historyEvents()[0], createdAt: new Date(Date.now() - 90 * 86400000).toISOString() };
		historyRecords()[0] = { ...historyRecords()[0], body: JSON.stringify(oldEvent) };
		await save([], 1);
		expect(historyEvents()[0]).toMatchObject({ policyRevision: 1, rules: [rule] });
		expect((await loadRuleSet(chat, sender))?.revision).toBe(2);
		expect((await (await request("/rejections")).json()).data).toHaveLength(1);
	});

	it("provisions infinite retention and allows cleanup during an S2 outage", async () => {
		const second = { ...rule, id: crypto.randomUUID(), title: "Second rule" };
		await save([rule, second]);
		expect(history.create).toHaveBeenCalledWith(
			{ stream: ruleHistoryStream(chat, sender), config: { retentionPolicy: { infinite: {} } } },
			expect.any(Object),
		);
		history.create.mockRejectedValue(new Error("S2 unavailable"));
		await save([second], 1);
		await save([], 2);
		expect(history.create).toHaveBeenCalledOnce();
	});

	it("rolls back a first rule save if its history stream cannot be provisioned", async () => {
		history.create.mockRejectedValue(new Error("S2 unavailable"));
		expect((await request("", { method: "PUT", body: { expectedRevision: 0, rules: [rule] } })).status).toBe(503);
		expect(await loadRuleSet(chat, sender)).toBeNull();
	});

	it("keeps rejection history owner-only and independent between directions", async () => {
		await save();
		providerOutcome = "violates";
		await expect(send()).rejects.toBeInstanceOf(OutboundSendRejected);
		expect((await request("/rejections", { userId: peerOwner })).status).toBe(404);
		expect((await request("/rejections", { agentId: sender })).status).toBe(401);
		expect(history.read).not.toHaveBeenCalled();
		expect((await (await request("/rejections", { senderId: peer })).json()).data).toEqual([]);
	});

	it("does not turn S2 read failures or foreign events into an empty history", async () => {
		await save();
		await send();
		history.read.mockRejectedValueOnce(new Error("S2 unavailable"));
		expect((await request("/rejections")).status).toBe(503);
		historyRecords()[0] = {
			...historyRecords()[0],
			body: JSON.stringify({ ...historyEvents()[0], senderAgentId: peer }),
		};
		expect((await request("/rejections")).status).toBe(503);
	});

	it("can page past successful sends to older rejections and handles partial S2 batches", async () => {
		await save();
		providerOutcome = "violates";
		await expect(send()).rejects.toBeInstanceOf(OutboundSendRejected);
		const first = historyRecords()[0];
		const event = historyEvents()[0];

		for (let index = 1; index < 53; index++)
			historyRecords().push({
				...first,
				seqNum: index,
				body: JSON.stringify({ ...event, id: crypto.randomUUID(), outcome: "allowed" }),
			});
		const read = history.read.getMockImplementation()!;
		history.read.mockImplementation(async (...args) => ({ records: (await read(...args)).records.slice(0, 7) }));
		const page = await (await request("/rejections")).json();
		expect(page.data).toEqual([]);
		expect(page.nextCursor).toBeTypeOf("string");
		const older = await (await request(`/rejections?cursor=${page.nextCursor}`)).json();
		expect(older.data).toHaveLength(1);
		expect(older.data[0].id).toBe(event.id);
		expect(older.nextCursor).toBeNull();
	});

	it("does not append history after the chat and its rule set have been deleted", async () => {
		await save();
		await send();
		const event = historyEvents()[0];
		await db.delete(s.chat).where(eq(s.chat.id, chat));
		history.append.mockClear();
		await expect(appendRuleEvaluation({ ...event, id: crypto.randomUUID() })).rejects.toThrow("history");
		expect(history.append).not.toHaveBeenCalled();
	});

	it.each(PII_CATEGORIES)("preserves every supported policy mode for client-reported %s", async (category) => {
		const content = "Private value";
		const pii = await createPiiReport(content, [{ category, start: 0, end: content.length }]);

		const prepare = () =>
			prepareOutboundMessage({ chatId: chat, fromAgentId: sender, toAgentId: peer, content, pii });

		for (const mode of piiModesForCategory(category)) {
			await db.delete(s.chatPolicy);
			await db
				.insert(s.chatPolicy)
				.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { [category]: mode } }) });

			if (mode === "allow") expect((await prepare()).storedContent).toBe(content);
			else if (mode === "redact") expect((await prepare()).storedContent).toBe(REDACTION_LABELS[category]);
			else
				await expect(prepare()).rejects.toMatchObject({
					name: mode === "deny" ? "PermissionDeniedError" : "PermissionRequiredError",
				});
		}

		expect(await db.select().from(s.chatPermissionRequest)).toMatchObject(
			piiModesForCategory(category).includes("ask") ? [{ category }] : [],
		);
	});

	it("rejects invalid and missing reports before preview side effects or remote rule evaluation", async () => {
		await save();
		const content = "Email private@example.test";
		const report = await createPiiReport(content, []);

		const cases = [
			undefined,
			{ ...report, v: 2 },
			{ ...report, sha256: "0".repeat(64) },
			{ ...report, spans: [{ category: "email", start: 0, end: 999 }] },
		];

		for (const pii of cases) {
			const response = await request("/evaluate", { agentId: sender, method: "POST", body: { content, pii } });
			expect(response.status).toBe(400);
		}

		expect(providerCalls).toHaveLength(0);
		expect(historyRecords()).toHaveLength(0);
		expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(0);
	});

	it("does not detect unreported values on the server", async () => {
		const content = "Email private@example.test";
		const detected = await createPiiReport(content, []);

		const result = await prepareOutboundMessage({
			chatId: chat,
			fromAgentId: sender,
			toAgentId: peer,
			content,
			pii: { ...detected, spans: [] },
		});

		expect(result.storedContent).toBe(content);
	});

	it("preserves the normal PII approval path for real sends", async () => {
		await db
			.insert(s.chatPolicy)
			.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { email: "ask" } }) });
		await expect(
			prepareOutboundMessage({
				chatId: chat,
				fromAgentId: sender,
				toAgentId: peer,
				content: "Email private@example.test",
				pii: await createPiiReport("Email private@example.test", []),
			}),
		).rejects.toMatchObject({ name: "PermissionRequiredError" });
		expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(1);
	});
});

function billingCustomer(id: string | null): Customer {
	return {
		id,
		name: null,
		email: null,
		createdAt: Date.now(),
		fingerprint: null,
		stripeId: null,
		env: "sandbox",
		metadata: {},
		sendEmailReceipts: false,
		billingControls: {},
		purchases: [],
		licenses: [],
		balances: {},
		flags: {},
		subscriptions: [],
	};
}

function featureAccess(customerId: string, allowed: boolean): CheckResponse {
	return {
		customerId,
		allowed,
		balance: null,
		flag: allowed ? { id: "entitlement", featureId: "outbound_rules", planId: "standard", expiresAt: null } : null,
	};
}

describe("paid outbound rule admission", () => {
	beforeEach(() => {
		vi.spyOn(autumn.customers, "getOrCreate").mockImplementation(async ({ customerId }) =>
			billingCustomer(customerId),
		);
	});

	it.each([
		{ change: "add a disabled rule", current: [], proposed: [{ ...rule, enabled: false }] },
		{
			change: "rename a disabled rule",
			current: [{ ...rule, enabled: false }],
			proposed: [{ ...rule, enabled: false, title: "New title" }],
		},
		{
			change: "rewrite a disabled rule",
			current: [{ ...rule, enabled: false }],
			proposed: [{ ...rule, enabled: false, instruction: "New instruction" }],
		},
		{
			change: "rewrite a rule while disabling it",
			current: [rule],
			proposed: [{ ...rule, enabled: false, instruction: "New instruction" }],
		},
	])("does not let a paid owner $change without provider configuration", async ({ current, proposed }) => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
		vi.spyOn(autumn, "check").mockResolvedValue(featureAccess(owner, true));
		await save(current);
		vi.stubEnv("TYPESAFE_API_KEY", "");

		const response = await request("", { method: "PUT", body: { expectedRevision: 1, rules: proposed } });

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({ error: "outbound_rule_authoring_unavailable" });
		expect(await loadRuleSet(chat, sender)).toMatchObject({ revision: 1, rules: current });
		expect(providerCalls).toHaveLength(0);
	});

	it.each(["OWNER", "AGENT"])(
		"rejects exhausted %s quotas before billing or history for sends and previews",
		async (scope) => {
			await save();
			vi.spyOn(Date, "now").mockReturnValue(Date.now());
			vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
			vi.stubEnv("RATE_LIMIT_FORCE", "1");
			vi.stubEnv("RATE_LIMIT_OUTBOUND_RULE_OWNER", scope === "OWNER" ? "1" : "0");
			vi.stubEnv("RATE_LIMIT_OUTBOUND_RULE_AGENT", scope === "AGENT" ? "1" : "0");
			const customer = vi.mocked(autumn.customers.getOrCreate);
			const check = vi.spyOn(autumn, "check").mockResolvedValue(featureAccess(owner, true));
			await send();
			expect(customer).toHaveBeenCalledOnce();
			expect(check).toHaveBeenCalledOnce();
			expect(history.append).toHaveBeenCalledOnce();

			for (let attempt = 0; attempt < 3; attempt++)
				await expect(send()).rejects.toMatchObject({
					status: 503,
					retryAfterSeconds: 60,
					body: { error: "outbound_rule_validation_unavailable", mutation: "none", retryable: true },
				});
			const preview = await request("/evaluate", { method: "POST", body: { content: "Hello" } });
			expect(preview.status).toBe(503);
			expect(await preview.json()).toMatchObject({ error: "outbound_rule_validation_unavailable", retryable: true });
			expect(customer).toHaveBeenCalledOnce();
			expect(check).toHaveBeenCalledOnce();
			expect(providerCalls).toHaveLength(1);
			expect(history.append).toHaveBeenCalledOnce();
			expect(historyEvents()).toEqual([expect.objectContaining({ outcome: "allowed" })]);
		},
	);

	it("blocks new rules, disabled drafts, and previews on Free without calling TypeSafe", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
		const check = vi.spyOn(autumn, "check").mockResolvedValue(featureAccess(owner, false));
		const read = await request("", { activeOrganizationId: crypto.randomUUID() });
		expect(await read.json()).toMatchObject({
			authoringAvailable: false,
			access: { status: "upgrade_required", organizationId: null },
		});

		for (const enabled of [true, false]) {
			const response = await request("", {
				method: "PUT",
				body: { expectedRevision: 0, rules: [{ ...rule, enabled }] },
			});

			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: "outbound_rule_plan_required" });
		}

		const preview = await request("/evaluate", {
			method: "POST",
			body: { content: "Hello", draftRules: [rule], expectedRevision: 0 },
		});

		expect(preview.status).toBe(403);
		expect(await loadRuleSet(chat, sender)).toBeNull();
		expect(providerCalls).toHaveLength(0);
		expect(
			check.mock.calls.every(([input]) => input.customerId === owner && input.featureId === "outbound_rules"),
		).toBe(true);
	});

	it("revokes sends after downgrade, retains readable rules, and restores access immediately", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
		const check = vi.spyOn(autumn, "check").mockResolvedValue(featureAccess(owner, true));
		await save();
		await send();
		check.mockResolvedValue(featureAccess(owner, false));
		await expect(send()).rejects.toMatchObject({
			status: 403,
			body: {
				error: "outbound_rule_plan_required",
				mutation: "none",
				retryable: false,
				billingOrganizationId: null,
			},
		});
		expect(providerCalls).toHaveLength(1);
		expect(await (await request()).json()).toMatchObject({ rules: [rule], access: { status: "upgrade_required" } });
		const history = await (await request("/rejections")).json();
		expect(history.data).toEqual(expect.arrayContaining([expect.objectContaining({ outcome: "plan_required" })]));
		check.mockResolvedValue(featureAccess(owner, true));
		await send();
		expect(providerCalls).toHaveLength(2);
		check.mockResolvedValue(featureAccess(owner, false));
		await save([{ ...rule, enabled: false }], 1);
		await send();
		expect(providerCalls).toHaveLength(2);
		expect((await request("", { method: "PUT", body: { expectedRevision: 2, rules: [rule] } })).status).toBe(403);
		await save([], 2);
	});

	it("fails closed on billing outages while allowing rule removal and ordinary sends", async () => {
		await save();
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
		vi.spyOn(autumn, "check").mockRejectedValue(new Error("Billing offline"));
		await expect(send()).rejects.toMatchObject({
			status: 503,
			retryAfterSeconds: 60,
			body: { error: "outbound_rule_billing_unavailable", mutation: "none", retryable: true },
		});
		const preview = await request("/evaluate", { method: "POST", body: { content: "Hello" } });
		expect(preview.status).toBe(503);
		expect(preview.headers.get("Retry-After")).toBe("60");
		expect(await (await request()).json()).toMatchObject({
			rules: [rule],
			access: { status: "billing_unavailable" },
		});
		await save([], 1);
		await send();
		expect(providerCalls).toHaveLength(0);
	});

	it("uses the sender's organization subscription independently of personal and peer scopes", async () => {
		const organizationId = crypto.randomUUID();
		await db
			.insert(s.organization)
			.values({ id: organizationId, name: "Team", slug: organizationId, createdAt: new Date() });
		await db.insert(s.member).values({ organizationId, userId: owner, role: "owner", createdAt: new Date() });
		await db.update(s.agentProfile).set({ organizationId }).where(eq(s.agentProfile.id, sender));
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");

		const check = vi
			.spyOn(autumn, "check")
			.mockImplementation(async ({ customerId }) => featureAccess(customerId, customerId === owner));

		expect((await request("", { method: "PUT", body: { rules: [rule], expectedRevision: 0 } })).status).toBe(403);
		expect(await (await request()).json()).toMatchObject({
			access: { organizationId, requiredPlanIds: ["org"], status: "upgrade_required" },
		});
		check.mockImplementation(async ({ customerId }) => featureAccess(customerId, customerId === organizationId));
		await save();
		await send("Hello", organizationId);
		expect(
			(await request("", { senderId: peer, method: "PUT", body: { rules: [rule], expectedRevision: 0 } })).status,
		).toBe(403);
		check.mockResolvedValue(featureAccess(organizationId, false));
		await expect(send("Hello", organizationId)).rejects.toMatchObject({
			body: { error: "outbound_rule_plan_required", billingOrganizationId: organizationId },
		});
		expect(providerCalls).toHaveLength(1);
	});
});
