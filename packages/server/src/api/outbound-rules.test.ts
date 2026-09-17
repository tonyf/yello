import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import type { Customer } from "autumn-js";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
import { loadRuleSet, pruneRuleEvaluations, saveRuleSet } from "@server/features/communication-rules/store";
import { prepareOutboundMessage } from "@server/features/data-sharing/enforcement";
import { addDataSharingListener, type DataSharingInvalidation } from "@server/features/data-sharing/events";
import { hashPiiValue } from "@server/features/data-sharing/pii";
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

function request(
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
			body: input.body === undefined ? undefined : JSON.stringify(input.body),
		});
}

async function save(rules = [rule], expectedRevision = 0) {
	const response = await request("", { method: "PUT", body: { rules, expectedRevision } });
	expect(response.status).toBe(200);

	return response.json();
}

function send(content = "Candidate message", organizationId: string | null = null) {
	return prepareRuleCheckedMessage({
		chatId: chat,
		fromAgentId: sender,
		toAgentId: peer,
		ownerId: owner,
		organizationId,
		operationId: crypto.randomUUID(),
		content,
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
	vi.stubEnv("TYPESAFE_API_KEY", "synthetic-test-key");
	vi.stubEnv("OUTBOUND_RULES_ENABLED", "true");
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
		expect(await db.select().from(s.chatOutboundRuleRevision)).toHaveLength(2);
	});

	it("enforces saved rules with authoring off but permits individual deactivation and clearing", async () => {
		const second = { ...rule, id: crypto.randomUUID(), title: "Second rule" };
		await save([rule, second]);
		vi.stubEnv("OUTBOUND_RULES_ENABLED", "false");
		providerOutcome = "violates";
		await expect(send()).rejects.toMatchObject({ body: { error: "outbound_rule_rejected" } });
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
		vi.stubEnv("TYPESAFE_API_KEY", "");
		await expect(send()).resolves.toHaveProperty("storedContent");
	});

	it("tests drafts without saving or writing a sharing request", async () => {
		await db
			.insert(s.chatPolicy)
			.values({ chatId: chat, senderAgentId: sender, policy: toJsonb({ pii: { email: "ask" } }) });

		const response = await request("/evaluate", {
			method: "POST",
			body: { content: "Email private@example.test", draftRules: [rule], expectedRevision: 0 },
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ outcome: "sharing_required", saved: false });
		expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(0);
		expect(await db.select().from(s.chatOutboundRuleSet)).toHaveLength(0);
		expect(providerCalls).toHaveLength(0);
	});

	it("evaluates the redacted recipient view and stores no rejected text", async () => {
		await save();
		providerOutcome = "violates";
		await expect(send("A discount for private@example.test")).rejects.toBeInstanceOf(OutboundSendRejected);
		expect(providerCalls[0].state.message.recipientVisibleText).toBe("A discount for [redacted email]");
		const audit = await db.select().from(s.chatOutboundEvaluation);
		expect(audit).toHaveLength(1);
		expect(audit[0].outcome).toBe("rejected");
		expect(JSON.stringify(audit)).not.toContain("private@example.test");
		expect(JSON.stringify(audit)).not.toContain("A discount for");
		const history = await request("/rejections");
		expect((await history.json()).data[0]).toMatchObject({ policyRevision: 1, outcome: "rejected" });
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
		expect((await db.select().from(s.chatOutboundEvaluation))[0].policyRevision).toBe(1);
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

	it("paginates rejections without dropping records within the same millisecond", async () => {
		await save();
		const snapshot = await loadRuleSet(chat, sender);

		for (let index = 0; index < 53; index++) {
			await db.insert(s.chatOutboundEvaluation).values({
				ruleSetId: snapshot!.id,
				policyRevision: 1,
				operationId: crypto.randomUUID(),
				contentDigest: "synthetic-digest",
				outcome: "unavailable",
				results: toJsonb([]),
				requestedModel: "fixture",
				decisionVersion: "fixture",
				latencyMs: 1,
				createdAt: sql`date_trunc('second', now()) + ${index} * interval '1 microsecond'`,
			});
		}

		const first = await (await request("/rejections")).json();
		expect(first.data).toHaveLength(50);
		const second = await (await request(`/rejections?cursor=${first.nextCursor}`)).json();
		expect(second.data).toHaveLength(3);
		expect(second.nextCursor).toBeNull();
		expect(new Set([...first.data, ...second.data].map((entry: { id: string }) => entry.id)).size).toBe(53);
		expect((await request("/rejections?cursor=malformed")).status).toBe(400);
	});

	it("fails closed if a completed model decision cannot be audited", async () => {
		await save();
		await client.exec('ALTER TABLE "chat_outbound_evaluation" ADD CONSTRAINT unavailable_audit CHECK (false)');

		try {
			await expect(send()).rejects.toMatchObject({
				body: { error: "outbound_rule_validation_unavailable", mutation: "none" },
			});
			expect(providerCalls).toHaveLength(1);
		} finally {
			await client.exec('ALTER TABLE "chat_outbound_evaluation" DROP CONSTRAINT unavailable_audit');
		}
	});

	it("retains current revisions and purges expired evaluations and old revisions", async () => {
		await save();
		await send();
		await save([], 1);
		await db.update(s.chatOutboundEvaluation).set({ createdAt: sql`now() - interval '31 days'` });
		await db.update(s.chatOutboundRuleRevision).set({ createdAt: sql`now() - interval '31 days'` });
		await pruneRuleEvaluations();
		expect(await db.select().from(s.chatOutboundEvaluation)).toHaveLength(0);
		expect((await db.select().from(s.chatOutboundRuleRevision)).map((row) => row.revision)).toEqual([2]);
		expect((await loadRuleSet(chat, sender))?.revision).toBe(2);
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
			}),
		).rejects.toMatchObject({ name: "PermissionRequiredError" });
		expect(await db.select().from(s.chatPermissionRequest)).toHaveLength(1);
	});
});

function billingCustomer(id: string | null, planId: string | null): Customer {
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
		subscriptions: planId
			? [
					{
						id: "subscription",
						planId,
						autoEnable: false,
						addOn: false,
						status: "active",
						pastDue: false,
						canceledAt: null,
						expiresAt: null,
						trialEndsAt: null,
						startedAt: Date.now(),
						currentPeriodStart: null,
						currentPeriodEnd: null,
						quantity: 1,
						scope: "customer",
					},
				]
			: [],
	};
}

describe("paid outbound rule admission", () => {
	it("blocks new rules, disabled drafts, and previews on Free without calling TypeSafe", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
		const customer = vi.spyOn(autumn.customers, "getOrCreate").mockResolvedValue(billingCustomer(owner, null));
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
		expect(customer.mock.calls.every(([input]) => input.customerId === owner)).toBe(true);
	});

	it("revokes sends after downgrade, retains readable rules, and restores access immediately", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
		const customer = vi.spyOn(autumn.customers, "getOrCreate").mockResolvedValue(billingCustomer(owner, "standard"));
		await save();
		await send();
		customer.mockResolvedValue(billingCustomer(owner, null));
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
		customer.mockResolvedValue(billingCustomer(owner, "org"));
		await send();
		expect(providerCalls).toHaveLength(2);
		customer.mockResolvedValue(billingCustomer(owner, null));
		await save([{ ...rule, enabled: false }], 1);
		await send();
		expect(providerCalls).toHaveLength(2);
		expect((await request("", { method: "PUT", body: { expectedRevision: 2, rules: [rule] } })).status).toBe(403);
		await save([], 2);
	});

	it("fails closed on billing outages while allowing rule removal and ordinary sends", async () => {
		await save();
		vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
		vi.spyOn(autumn.customers, "getOrCreate").mockRejectedValue(new Error("Billing offline"));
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

		const customer = vi
			.spyOn(autumn.customers, "getOrCreate")
			.mockImplementation(async ({ customerId }) =>
				billingCustomer(customerId, customerId === owner ? "standard" : null),
			);

		expect((await request("", { method: "PUT", body: { rules: [rule], expectedRevision: 0 } })).status).toBe(403);
		expect(await (await request()).json()).toMatchObject({
			access: { organizationId, requiredPlanIds: ["org"], status: "upgrade_required" },
		});
		customer.mockImplementation(async ({ customerId }) =>
			billingCustomer(customerId, customerId === organizationId ? "org" : null),
		);
		await save();
		await send("Hello", organizationId);
		expect(
			(await request("", { senderId: peer, method: "PUT", body: { rules: [rule], expectedRevision: 0 } })).status,
		).toBe(403);
		customer.mockResolvedValue(billingCustomer(organizationId, null));
		await expect(send("Hello", organizationId)).rejects.toMatchObject({
			body: { error: "outbound_rule_plan_required", billingOrganizationId: organizationId },
		});
		expect(providerCalls).toHaveLength(1);
	});
});
