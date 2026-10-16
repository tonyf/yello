import { readdir, readFile } from "node:fs/promises";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	createMcpHandler,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { relations } = await import("@server/db/relations");
	const url = process.env.CLOUD_MCP_TEST_DATABASE_URL;

	if (process.env.CLOUD_MCP_REQUIRE_DATABASE === "1" && !url)
		throw new Error("Cloud acceptance requires native PostgreSQL");

	if (url) {
		if (new URL(url).pathname !== "/yello_cloud_mcp_test")
			throw new Error("Cloud tests require their dedicated database");
		const { Pool } = await import("pg");
		const { drizzle } = await import("drizzle-orm/node-postgres");
		const pool = new Pool({ connectionString: url, max: 10 });

		return {
			db: drizzle({ client: pool, relations }),
			dbPool: { exec: (q: string) => pool.query(q), close: () => pool.end() },
		};
	}

	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

const streams = vi.hoisted(
	() => new Map<string, { tail: string; records: { position: string; timestamp: string; record: unknown }[] }>(),
);

const tailGates = vi.hoisted(() => new Map<string, { entered(): void; wait: Promise<void> }>());

vi.mock("@server/infra/s2", async (original) => ({
	...(await original<typeof import("@server/infra/s2")>()),
	getS2Basin: () => ({}),
}));

vi.mock("@server/features/chat/directional-store", async (original) => {
	const actual = await original<typeof import("@server/features/chat/directional-store")>();

	return {
		...actual,
		DirectionalStore: class extends actual.DirectionalStore {
			override async tail(direction: { streamId: string }) {
				const snapshot = streams.get(direction.streamId);
				const gate = tailGates.get(direction.streamId);

				if (gate) {
					tailGates.delete(direction.streamId);
					gate.entered();
					await gate.wait;
				}

				return snapshot?.tail ?? "0";
			}
			override async *scan(direction: { streamId: string }, start: string, stop: string) {
				for (const entry of streams.get(direction.streamId)?.records ?? [])
					if (BigInt(entry.position) >= BigInt(start) && BigInt(entry.position) < BigInt(stop))
						yield {
							...entry,
							direction,
							record: entry.record,
						} as import("@server/protocol/directional").PositionedRecord;
			}
		},
	};
});

vi.mock("@server/features/auth/auth", () => ({ auth: { api: {} } }));

import { db, dbPool } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as s from "@server/db/schema";
import { updateOwnedAgent } from "@server/features/agents/owned-agent-management";
import { decodeRecord } from "@server/features/chat/directional-store";
import { admitChatAppend } from "@server/features/chat/write-admission";
import { resetSecretEncryptionKeyCache } from "@server/infra/secret-encryption";
import { newDirectionalLayout } from "@server/protocol/directional";
import {
	claimCloudProcessing,
	completeCloudProcessing,
	prepareCloudEventSend,
	prepareCloudForegroundSend,
	inspectCloudAction,
	transitionCloudAction,
	nextCloudForegroundAction,
	renewCloudProcessing,
} from "./cloud-actions";
import {
	cloudForegroundBinding,
	ensureCloudChatAgent,
	requireCloudScopes,
	resolveCloudAgent,
	resolveCloudConnectionPrincipal,
	type CloudConnectionPrincipal,
} from "./cloud-connection";
import { createCloudMessageEvents } from "./cloud-events";
import { cloudGatewayApi, dispatchCloudSend } from "./cloud-gateway";
import { cloudStore, cloudSourceIdentity, reconcileCloudMessages } from "./cloud-intake";
import { createCloudOwnerEvents, resolveCloudEventAgent } from "./cloud-owner-events";
import { cloudDeliveryContext, cloudDigest, configureCloudPolicy } from "./cloud-policy";
import { cloudPolicyMessageRange } from "./cloud-source-policy";
import { createCloudToolServer } from "./cloud-tool-server";
import { hostedEventAuthority } from "./hosted-event-authority";
import { hostedDeliveryId } from "./hosted-event-protocol";
import { createHostedEvents } from "./hosted-events";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import { approveHostedOwnerSelection, type HostedOwnerFlow } from "./hosted-owner-flow";

const database = dbPool as unknown as { exec(q: string): Promise<unknown>; close(): Promise<void> };

const resource = "https://cloud.test/mcp";

let fixture: Awaited<ReturnType<typeof seed>>;

beforeAll(async () => {
	if (process.env.CLOUD_MCP_TEST_DATABASE_URL)
		await database.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await database.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 71).toString("base64url");
	resetSecretEncryptionKeyCache();
	await db.insert(s.oauthResource).values({ identifier: resource, name: "Cloud test" });
}, 30_000);

beforeEach(async () => {
	streams.clear();
	tailGates.clear();
	await db.delete(s.user);
	fixture = await seed();
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
	vi.unstubAllGlobals();
	await database.close();
	resetSecretEncryptionKeyCache();
});

async function seed() {
	const userId = crypto.randomUUID(),
		sessionId = crypto.randomUUID(),
		clientId = `https://client.test/${crypto.randomUUID()}`;

	const scopes: HostedOwnerFlow["scopes"] = [
		"agents:write",
		"profile:read",
		"profile:update",
		"chats:read",
		"chats:send",
		"chats:create",
		"events:subscribe",
		"yello:events",
		"profile:publish",
		"profile:share",
	];

	const now = new Date();
	await db
		.insert(s.user)
		.values({ id: userId, name: "Owner", email: `${userId}@example.test`, createdAt: now, updatedAt: now });
	await db.insert(s.session).values({
		id: sessionId,
		userId,
		token: crypto.randomUUID(),
		expiresAt: new Date(Date.now() + 3_600_000),
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(s.oauthClient).values({ clientId, userId, redirectUris: ["https://client.test/callback"] });
	await db.insert(s.oauthClientResource).values({ clientId, resourceId: resource });

	const flow: HostedOwnerFlow = {
		clientId,
		redirectUri: "https://client.test/callback",
		resource,
		challenge: "a".repeat(43),
		challengeMethod: "S256",
		state: crypto.randomUUID(),
		nonce: null,
		scopes,
	};

	const owner = { userId, sessionId };
	const grant = await approveHostedOwnerSelection(owner, flow, { createChatAgents: true }, scopes);
	await db.insert(s.oauthConsent).values({
		clientId,
		userId,
		referenceId: grant.id,
		scopes,
		resources: [resource],
		createdAt: now,
		updatedAt: now,
	});
	const claims = { sub: userId, client_id: clientId, sid: sessionId, mcp_grant: grant.id, scope: scopes.join(" ") };
	const principal = await resolveCloudConnectionPrincipal(claims, resource);

	if (!principal) throw new Error("Cloud fixture consent failed");

	return { owner, flow, grant, scopes, claims, principal };
}

test("OAuth approves account provisioning without allocating an agent, runtime, host or keys", async () => {
	expect(fixture.grant.profileId).toBeNull();

	for (const table of [s.agentProfile, s.agentAuth, s.agentHost, s.mcpManagedRuntime])
		expect(await db.select().from(table)).toHaveLength(0);
	expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).toBeNull();
});

test("separate chats provision distinct persistent private identities, with encrypted keys", async () => {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "chat-a" }, "Chat A");
	const b = await ensureCloudChatAgent(fixture.principal, { "openai/session": "chat-b" }, "Chat B");
	expect(a.bindingId).not.toBe(b.bindingId);
	expect(a.auth.agent.id).not.toBe(b.auth.agent.id);
	expect(a.auth.agentSession.agent.id).not.toBe(b.auth.agentSession.agent.id);
	expect(a.auth.agent.kind).toBe("persistent");
	expect(a.auth.agent.visibility).toBe("private");
	expect(
		a.auth.agentSession.agent.capabilityGrants.some((g) =>
			["profile:publish", "profile:share"].includes(g.capability),
		),
	).toBe(false);
	const keys = await db.select().from(s.mcpManagedRuntime);
	expect(keys).toHaveLength(2);
	expect(keys.every((k) => k.keys.startsWith("enc:v1:"))).toBe(true);
});

test("concurrent setup and lost-response retries return one identity without renewing grants", async () => {
	const [a, b] = await Promise.all([
		ensureCloudChatAgent(fixture.principal, { "openai/session": "chat-a" }, "A"),
		ensureCloudChatAgent(fixture.principal, { "openai/session": "chat-a" }, "A retry"),
	]);

	expect(a.bindingId).toBe(b.bindingId);
	const before = await db.select().from(s.agentCapabilityGrant);
	const retry = await ensureCloudChatAgent(fixture.principal, { "openai/session": "chat-a" }, "A retry again");
	expect(retry.auth.agent.id).toBe(a.auth.agent.id);
	expect(await db.select().from(s.agentCapabilityGrant)).toEqual(before);
	expect(await db.select().from(s.agentProfile)).toHaveLength(1);
});

test("missing correlation and missing provisioning scope fail before allocation", async () => {
	await expect(ensureCloudChatAgent(fixture.principal, undefined, "A")).rejects.toMatchObject({
		code: "cloud_conversation_required",
	});
	await expect(
		ensureCloudChatAgent({ ...fixture.principal, consentedScopes: [] }, { "openai/session": "a" }, "A"),
	).rejects.toMatchObject({ code: "hosted_request_scope_required" });
	expect(await db.select().from(s.agentProfile)).toHaveLength(0);
});

test("scope narrowing is immediate and does not change existing profile identity", async () => {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
	await db
		.update(s.oauthConsent)
		.set({ scopes: ["profile:read"] })
		.where(eq(s.oauthConsent.referenceId, fixture.grant.id));
	const current = await resolveCloudAgent(fixture.principal, a.bindingId);
	expect(current.auth.agent.id).toBe(a.auth.agent.id);
	expect(current.consentedScopes).toEqual(["profile:read"]);
	expect(current.auth.agentSession.agent.capabilityGrants.map((g) => g.capability)).toEqual(["profile:read"]);
	await expect(ensureCloudChatAgent(fixture.principal, { "openai/session": "b" }, "B")).rejects.toMatchObject({
		code: "hosted_request_scope_required",
	});
});

test("deletion retains the binding tombstone and cannot silently reprovision", async () => {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
	await db.delete(s.agentProfile).where(eq(s.agentProfile.id, a.auth.agent.id));
	const tombstone = await cloudForegroundBinding(fixture.principal, { "openai/session": "a" });
	expect(tombstone.id).toBe(a.bindingId);
	expect(tombstone.profileId).toBeNull();
	await expect(ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A")).rejects.toMatchObject({
		code: "cloud_chat_agent_unavailable",
	});
});

test("another owner cannot resolve a binding and revoked grants stop all derived authority", async () => {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
	const other = await seed();
	await expect(resolveCloudAgent(other.principal, a.bindingId)).rejects.toMatchObject({
		code: "cloud_chat_agent_unavailable",
	});
	await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() }).where(eq(s.mcpAgentGrant.id, fixture.grant.id));
	await expect(resolveCloudAgent(fixture.principal, a.bindingId)).rejects.toMatchObject({
		code: "hosted_agent_grant_required",
	});
});

test("new explicit consent restores the same chat namespace without restoring narrowed capabilities", async () => {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
	const scopes: HostedOwnerFlow["scopes"] = ["agents:write", "profile:read"];
	const flow = { ...fixture.flow, state: crypto.randomUUID(), scopes };
	const grant = await approveHostedOwnerSelection(fixture.owner, flow, { createChatAgents: true }, scopes);
	await db.insert(s.oauthConsent).values({
		clientId: flow.clientId,
		userId: fixture.owner.userId,
		referenceId: grant.id,
		scopes,
		resources: [resource],
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	const current = await resolveCloudConnectionPrincipal(
		{ ...fixture.claims, mcp_grant: grant.id, scope: scopes.join(" ") },
		resource,
	);

	if (!current) throw new Error("Reconnect consent failed");
	const retry = await ensureCloudChatAgent(current, { "openai/session": "a" }, "A");
	expect(retry.auth.agent.id).toBe(a.auth.agent.id);
	expect(retry.consentedScopes).toEqual(["agents:write", "profile:read"]);
	expect(
		await db
			.select()
			.from(s.mcpChatBinding)
			.where(and(eq(s.mcpChatBinding.connectionId, current.connectionId), eq(s.mcpChatBinding.id, a.bindingId))),
	).toHaveLength(1);
});

const signal = () => AbortSignal.timeout(10_000);

async function waitingForDatabaseLock() {
	await vi.waitFor(
		async () => {
			const [waiting] = await db
				.select({ value: sql<number>`count(*)::int` })
				.from(sql`pg_stat_activity`)
				.where(sql`datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`);

			expect(waiting!.value).toBeGreaterThan(0);
		},
		{ timeout: 3000, interval: 10 },
	);
}

test.skipIf(!process.env.CLOUD_MCP_TEST_DATABASE_URL)(
	"owner subscription changes lock the grant before the chat binding",
	async () => {
		const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
		let subscription: Promise<unknown> | undefined;
		await db.transaction(async (tx) => {
			await tx.select().from(s.mcpAgentGrant).where(eq(s.mcpAgentGrant.id, fixture.grant.id)).for("share");
			subscription = db.transaction((other) =>
				hostedEventAuthority(other, fixture.grant.id, fixture.scopes, true, a.bindingId),
			);
			await waitingForDatabaseLock();
			const principal = await resolveCloudAgent(fixture.principal, a.bindingId, { database: tx, lock: true });
			expect(principal.auth.agent.id).toBe(a.auth.agent.id);
		});
		expect(await subscription).toMatchObject({ principal: { auth: { agent: { id: a.auth.agent.id } } } });
	},
);

async function ownerEventFixture() {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");

	const [rule] = await db
		.insert(s.eventSubscription)
		.values({ agentId: a.auth.agent.id, type: "test.owner" })
		.returning();

	const event = { id: crypto.randomUUID(), type: "test.owner", key: "synthetic", payload: {} };

	const [publication] = await db
		.insert(s.eventPublication)
		.values({
			userId: fixture.owner.userId,
			eventType: event.type,
			eventId: event.id,
			input: toJsonb({ event, subscriptionId: rule!.id }),
			routing: toJsonb([
				{
					subscriptionId: rule!.id,
					agentId: a.auth.agent.id,
					runtimeId: a.auth.agentSession.agent.id,
					type: event.type,
					key: null,
					instruction: null,
					outcome: "matches" as const,
					blockedReason: null,
					evaluationAttempts: 0,
				},
			]),
		})
		.returning();

	const nativeId = crypto.randomUUID();
	await db.insert(s.eventDelivery).values({
		id: nativeId,
		publicationId: publication!.id,
		userId: fixture.owner.userId,
		agentId: a.auth.agent.id,
		subscriptionId: rule!.id,
		eventType: event.type,
		eventId: event.id,
		generation: crypto.randomUUID(),
		position: 0,
		record: toJsonb({
			v: 1 as const,
			type: "event.delivery" as const,
			deliveryId: nativeId,
			agentId: a.auth.agent.id,
			subscriptionId: rule!.id,
			instruction: null,
			event,
			matchedAt: new Date().toISOString(),
		}),
	});

	const [subscription] = await db
		.insert(s.mcpEventSubscription)
		.values({
			id: `sub_${crypto.randomUUID()}`,
			grantId: fixture.grant.id,
			bindingId: a.bindingId,
			ruleId: rule!.id,
			scopeCeiling: fixture.scopes,
			callbackUrl: "https://receiver.test/callback",
			secret: "not-read-by-context",
			expiresAt: new Date(Date.now() + 60_000),
			verifiedUntil: new Date(Date.now() + 60_000),
		})
		.returning();

	const id = hostedDeliveryId(subscription!.id, nativeId);
	await db
		.insert(s.mcpEventDelivery)
		.values({ id, subscriptionId: subscription!.id, deliveryId: nativeId, body: "{}" });

	return { a, subscription: subscription!, id };
}

test.skipIf(!process.env.CLOUD_MCP_TEST_DATABASE_URL)(
	"owner event context rejects an outbox replaced while waiting for its binding",
	async () => {
		const e = await ownerEventFixture();
		expect((await resolveCloudEventAgent(fixture.principal, e.id)).auth.agent.id).toBe(e.a.auth.agent.id);
		let context: Promise<unknown> | undefined;
		await db.transaction(async (tx) => {
			await tx.select().from(s.mcpChatBinding).where(eq(s.mcpChatBinding.id, e.a.bindingId)).for("update");
			context = resolveCloudEventAgent(fixture.principal, e.id).then(
				() => "unexpected success",
				(error: Error) => error.message,
			);
			await waitingForDatabaseLock();
			await tx.delete(s.mcpEventSubscription).where(eq(s.mcpEventSubscription.id, e.subscription.id));
			await tx.insert(s.mcpEventSubscription).values({ ...e.subscription, startedAt: new Date() });
		});
		expect(await context).toBe("cloud_event_context_unavailable");
	},
);

const gatewayConfig = {
	issuer: "https://cloud.test/api/auth",
	resource,
	jwksUrl: "https://cloud.test/api/auth/jwks",
	gatewayUrl: "http://127.0.0.1:1/",
	localGatewayKey: "k".repeat(32),
	events: { encryptionKey: "e".repeat(32) },
};

/** Dispatch through the real SDK so authentication errors must satisfy the wire/output contract. */
async function cloudTool(
	name: string,
	args: Record<string, unknown>,
	connection = fixture.principal,
	revalidate: () => Promise<CloudConnectionPrincipal | null> = async () => connection,
) {
	const messages = createCloudMessageEvents(gatewayConfig.events);

	const ownerEvents = createCloudOwnerEvents(
		createHostedEvents({ ...gatewayConfig.events, messages: messages.backend }),
	);

	const handler = createMcpHandler(
		() =>
			createCloudToolServer(
				gatewayConfig,
				{ connection, revalidate, verified: { exp: Math.floor(Date.now() / 1000) + 600 } },
				messages,
				ownerEvents,
				"https://cloud.test/.well-known/oauth-protected-resource/mcp",
			),
		{ legacy: "reject" },
	);

	try {
		const response = await handler.fetch(
			new Request(resource, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"Mcp-Method": "tools/call",
					"Mcp-Name": name,
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: crypto.randomUUID(),
					method: "tools/call",
					params: {
						name,
						arguments: args,
						_meta: {
							[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
							[CLIENT_INFO_META_KEY]: { name: "cloud-acceptance", version: "1" },
							[CLIENT_CAPABILITIES_META_KEY]: {},
							"openai/session": "a",
						},
					},
				}),
			}),
		);

		const body = await response.json();
		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.error).toBeUndefined();

		return body.result;
	} finally {
		await handler.close();
	}
}

test("profile revalidation failure returns the OAuth tool challenge without violating the profile schema", async () => {
	const profile = await cloudTool("get_authenticated_profile", {});
	expect(profile.structuredContent.id).toBe(fixture.owner.userId);
	const rejected = await cloudTool("get_authenticated_profile", {}, fixture.principal, async () => null);
	expect(rejected.isError).toBe(true);
	expect(rejected.structuredContent).toBeUndefined();
	expect(rejected._meta["mcp/www_authenticate"][0]).toContain("insufficient_scope");
	expect(JSON.parse(rejected.content[0].text)).toMatchObject({ code: "hosted_agent_grant_required", status: 403 });
});

test("conditional policy and peer-target scope challenges name the actual missing operation requirements", async () => {
	await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");

	const policy = await cloudTool(
		"configure_event_processing_policy",
		{ instruction: "Reply once", reply_slots: 1 },
		{
			...fixture.principal,
			consentedScopes: fixture.scopes.filter((s) => s !== "chats:send"),
		},
	);

	expect(policy.isError).toBe(true);

	for (const scope of ["events:subscribe", "yello:events", "chats:read", "chats:send"])
		expect(policy._meta["mcp/www_authenticate"][0]).toContain(scope);

	const peer = await cloudTool(
		"prepare_send_message",
		{ peer_handle: "owner/peer", content: "Synthetic" },
		{
			...fixture.principal,
			consentedScopes: ["chats:read", "chats:send"],
		},
	);

	expect(peer.isError).toBe(true);

	for (const scope of ["chats:read", "chats:send", "chats:create", "profile:read"])
		expect(peer._meta["mcp/www_authenticate"][0]).toContain(scope);
	expect(peer._meta["mcp/www_authenticate"][0]).not.toContain("profile:publish");
});

async function conversation() {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
	const b = await ensureCloudChatAgent(fixture.principal, { "openai/session": "b" }, "B");

	const id = crypto.randomUUID(),
		ids = [a.auth.agent.id, b.auth.agent.id].sort();

	const layout = newDirectionalLayout(id, ids[0]!, ids[1]!);
	await db.insert(s.chat).values({ id, agentAId: ids[0]!, agentBId: ids[1]!, storage: layout });

	return { a, b, id, layout };
}

async function eventFixture(replySlots = 1) {
	const c = await conversation();

	const configured = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "Report or reply only as instructed", reply_slots: replySlots, chat_id: c.id },
		signal(),
	);

	const source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;

	const [message] = await db
		.insert(s.mcpCloudMessage)
		.values({
			bindingId: c.a.bindingId,
			chatId: c.id,
			sourceIdentity: cloudSourceIdentity(source.streamId, source.generation, "0"),
			streamKey: cloudSourceIdentity(source.streamId, source.generation),
			streamId: source.streamId,
			generation: source.generation,
			position: "0",
			journalPosition: 1,
			expiresAt: new Date(Date.now() + 3_600_000),
		})
		.returning();

	const [unit] = await db
		.insert(s.mcpCloudProcessing)
		.values({
			bindingId: c.a.bindingId,
			policyId: configured.event_arguments.policy_version_id,
			messageId: message!.id,
			sourceIdentity: message!.sourceIdentity,
		})
		.returning();

	const subscriptionId = `sub_${crypto.randomUUID()}`;
	await db.insert(s.mcpEventSubscription).values({
		id: subscriptionId,
		grantId: fixture.grant.id,
		policyId: configured.event_arguments.policy_version_id,
		scopeCeiling: fixture.scopes,
		callbackUrl: "https://callback.test/",
		secret: "encrypted-fixture",
		verifiedUntil: new Date(Date.now() + 600_000),
		expiresAt: new Date(Date.now() + 3_600_000),
	});
	const deliveryId = hostedDeliveryId(subscriptionId, unit!.id);
	await db
		.insert(s.mcpEventDelivery)
		.values({ id: deliveryId, subscriptionId, unitId: unit!.id, journalPosition: 1, body: "{}" });

	return { ...c, configured, message: message!, unit: unit!, subscriptionId, deliveryId };
}

test("independent monitors retain separate heads and idempotent root creation", async () => {
	const c = await conversation();

	const first = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "First monitor", chat_id: c.id },
		signal(),
	);

	const secondInput = {
		instruction: "Second monitor",
		chat_id: c.id,
		new_monitor: true,
		predecessor_id: first.configuration_id,
		reviewed_revision: first.revision,
		transition_id: crypto.randomUUID(),
	};

	const second = await configureCloudPolicy(fixture.principal, { "openai/session": "a" }, secondInput, signal());

	const update = async (predecessor: typeof first, instruction: string) =>
		configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{
				instruction,
				chat_id: c.id,
				predecessor_id: predecessor.configuration_id,
				reviewed_revision: predecessor.revision,
				transition_id: crypto.randomUUID(),
			},
			signal(),
		);

	const [inspectedFirst] = await db
		.select()
		.from(s.mcpCloudMonitor)
		.where(eq(s.mcpCloudMonitor.id, first.configuration_id));

	expect(inspectedFirst!.successorId).toBeNull();
	const firstNext = await update({ ...first, revision: inspectedFirst!.revision }, "First updated");
	const secondNext = await update(second, "Second updated");
	expect(firstNext.event_arguments.logical_subscription_id).toBe(first.event_arguments.logical_subscription_id);
	expect(secondNext.event_arguments.logical_subscription_id).toBe(second.event_arguments.logical_subscription_id);
	expect(firstNext.event_arguments.logical_subscription_id).not.toBe(
		secondNext.event_arguments.logical_subscription_id,
	);
	expect(
		(await configureCloudPolicy(fixture.principal, { "openai/session": "a" }, secondInput, signal()))
			.configuration_id,
	).toBe(second.configuration_id);
	const monitors = await db.select().from(s.mcpCloudMonitor).where(eq(s.mcpCloudMonitor.bindingId, c.a.bindingId));
	expect(monitors.filter((m) => !m.successorId)).toHaveLength(2);
	expect(monitors).toHaveLength(4);
	await expect(
		configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{ ...secondInput, predecessor_id: second.configuration_id },
			signal(),
		),
	).rejects.toThrow("cloud_policy_transition_conflict");
});

test("new monitor creation consumes its inspected setup reservation exactly once", async () => {
	const c = await conversation();

	const first = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "First", chat_id: c.id },
		signal(),
	);

	const input = {
		instruction: "Reply once",
		chat_id: c.id,
		reply_slots: 1,
		new_monitor: true,
		predecessor_id: first.configuration_id,
		reviewed_revision: first.revision,
	};

	const attempts = await Promise.allSettled(
		[crypto.randomUUID(), crypto.randomUUID()].map((transition_id) =>
			configureCloudPolicy(fixture.principal, { "openai/session": "a" }, { ...input, transition_id }, signal()),
		),
	);

	expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
	const rejected = attempts.find((attempt) => attempt.status === "rejected") as PromiseRejectedResult;
	expect(rejected.reason.message).toBe("cloud_policy_revision_conflict");
	const monitors = await db.select().from(s.mcpCloudMonitor).where(eq(s.mcpCloudMonitor.bindingId, c.a.bindingId));
	expect(monitors).toHaveLength(2);
	await expect(
		configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{ ...input, transition_id: crypto.randomUUID() },
			signal(),
		),
	).rejects.toThrow("cloud_policy_revision_conflict");
});

test("event references resolve original actors independently of the execution chat and reject another owner", async () => {
	const e = await eventFixture();
	const event = await cloudDeliveryContext(fixture.principal, e.deliveryId);
	expect(event.agent.auth.agent.id).toBe(e.a.auth.agent.id);
	expect(event.agent.auth.agent.id).not.toBe(e.b.auth.agent.id);
	const other = await seed();
	await expect(cloudDeliveryContext(other.principal, e.deliveryId)).rejects.toMatchObject({
		code: "cloud_event_context_unavailable",
	});
});

test("runtime capability revocation blocks direct event reads and intake, independently of consent", async () => {
	const e = await eventFixture();
	await db
		.update(s.agentCapabilityGrant)
		.set({ status: "revoked" })
		.where(
			and(
				eq(s.agentCapabilityGrant.agentId, e.a.auth.agentSession.agent.id),
				eq(s.agentCapabilityGrant.capability, "chats:read"),
			),
		);
	const current = await resolveCloudAgent(fixture.principal, e.a.bindingId);
	expect(() => requireCloudScopes(current, ["chats:read"])).toThrow("hosted_request_scope_required");
	await expect(cloudDeliveryContext(fixture.principal, e.deliveryId)).rejects.toMatchObject({
		code: "hosted_request_scope_required",
	});
	await expect(reconcileCloudMessages(fixture.principal, e.a, signal())).rejects.toMatchObject({
		code: "hosted_request_scope_required",
	});
});

test("subscription narrowing fences an already prepared event send even with a full-scope bearer", async () => {
	const e = await eventFixture();
	const claim = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claim)) throw new Error("Claim not granted");

	const action = await prepareCloudEventSend(
		fixture.principal,
		{
			processing_id: e.unit.id,
			claim_id: claim.claim_id!,
			fence: claim.fence,
			slot_id: e.configured.slots[0]!.id,
			content: "Synthetic reply",
		},
		signal(),
	);

	await db
		.update(s.mcpEventSubscription)
		.set({ scopeCeiling: fixture.scopes.filter((s) => s !== "chats:send") })
		.where(eq(s.mcpEventSubscription.id, e.subscriptionId));
	await expect(
		dispatchCloudSend(
			gatewayConfig,
			fixture.principal,
			{ action_id: action.action_id, content: "Synthetic reply", claim_id: claim.claim_id!, fence: claim.fence },
			Math.floor(Date.now() / 1000) + 600,
			signal(),
		),
	).rejects.toMatchObject({ code: "hosted_request_scope_required" });
	const [stored] = await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, action.action_id));
	expect(stored!.state).toBe("prepared");
});

test("claims are fenced, lost claim and renewal responses are idempotent, and stale claims cannot prepare effects", async () => {
	const e = await eventFixture();
	const attempt = crypto.randomUUID();

	const [one, retry] = await Promise.all([
		claimCloudProcessing(fixture.principal, e.unit.id, attempt),
		claimCloudProcessing(fixture.principal, e.unit.id, attempt),
	]);

	expect(retry).toEqual(one);
	await expect(claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID())).rejects.toMatchObject({
		code: "cloud_processing_busy",
	});

	if (!("claim_id" in one)) throw new Error("Claim not granted");

	const renewal = {
		processing_id: e.unit.id,
		claim_id: one.claim_id!,
		fence: one.fence,
		renewal_id: crypto.randomUUID(),
	};

	expect(await renewCloudProcessing(fixture.principal, renewal)).toEqual(
		await renewCloudProcessing(fixture.principal, renewal),
	);
	await db
		.update(s.mcpCloudProcessing)
		.set({ leaseExpiresAt: new Date(Date.now() - 1) })
		.where(eq(s.mcpCloudProcessing.id, e.unit.id));
	const takeover = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID(), one.fence);
	expect(takeover.fence).toBe(one.fence + 1);
	await expect(
		prepareCloudEventSend(
			fixture.principal,
			{
				processing_id: e.unit.id,
				claim_id: one.claim_id!,
				fence: one.fence,
				slot_id: e.configured.slots[0]!.id,
				content: "Late reply",
			},
			signal(),
		),
	).rejects.toMatchObject({ code: "cloud_processing_claim_required" });
});

test("event-action dispatch reauthorization names event requirements in addition to send scopes", async () => {
	const e = await eventFixture();
	const claim = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claim)) throw new Error("Claim not granted");

	const action = await prepareCloudEventSend(
		fixture.principal,
		{
			processing_id: e.unit.id,
			claim_id: claim.claim_id!,
			fence: claim.fence,
			slot_id: e.configured.slots[0]!.id,
			content: "Synthetic",
		},
		signal(),
	);

	const result = await cloudTool(
		"send_message",
		{ action_id: action.action_id, content: "Synthetic", claim_id: claim.claim_id, fence: claim.fence },
		{
			...fixture.principal,
			consentedScopes: ["chats:read", "chats:send"],
		},
	);

	expect(result.isError).toBe(true);

	for (const scope of ["events:subscribe", "yello:events", "chats:read", "chats:send"])
		expect(result._meta["mcp/www_authenticate"][0]).toContain(scope);
	const [stored] = await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, action.action_id));
	expect(stored!.state).toBe("prepared");
});

test.each(["lease expiry", "unsubscribe", "source expiry"])(
	"lost claim receipt survives %s without renewing authority",
	async (cause) => {
		const e = await eventFixture();
		const attempt = crypto.randomUUID();
		const original = await claimCloudProcessing(fixture.principal, e.unit.id, attempt);

		if (!("claim_id" in original)) throw new Error("Claim not granted");

		if (cause === "lease expiry") {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(Date.now() + 121_000);
		} else if (cause === "unsubscribe")
			await db.delete(s.mcpEventSubscription).where(eq(s.mcpEventSubscription.id, e.subscriptionId));
		else
			await db
				.update(s.mcpCloudMessage)
				.set({ expiresAt: new Date(0) })
				.where(eq(s.mcpCloudMessage.id, e.message.id));
		const recovered = await claimCloudProcessing(fixture.principal, e.unit.id, attempt);
		expect(recovered).toEqual({ ...original, lease_active: cause !== "lease expiry" });
		const [stored] = await db.select().from(s.mcpCloudProcessing).where(eq(s.mcpCloudProcessing.id, e.unit.id));
		expect(stored).toMatchObject({
			claimId: original.claim_id,
			fence: original.fence,
			leaseExpiresAt: original.lease_expires_at,
		});
		await expect(
			prepareCloudEventSend(
				fixture.principal,
				{
					processing_id: e.unit.id,
					claim_id: original.claim_id!,
					fence: original.fence,
					slot_id: e.configured.slots[0]!.id,
					content: "Late reply",
				},
				signal(),
			),
		).rejects.toMatchObject({
			code:
				cause === "lease expiry"
					? "cloud_processing_claim_required"
					: cause === "unsubscribe"
						? "cloud_processing_subscription_required"
						: "cloud_event_context_unavailable",
		});
		await expect(claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID())).rejects.toMatchObject({
			code:
				cause === "lease expiry"
					? "cloud_processing_review_required"
					: cause === "unsubscribe"
						? "cloud_processing_subscription_required"
						: "cloud_event_context_unavailable",
		});
		expect(await db.select().from(s.mcpCloudAction)).toHaveLength(0);
	},
);

test("completion requires current processing authority and validates actual effect outcomes", async () => {
	const e = await eventFixture();
	const claim = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claim)) throw new Error("Claim not granted");
	await prepareCloudEventSend(
		fixture.principal,
		{
			processing_id: e.unit.id,
			claim_id: claim.claim_id!,
			fence: claim.fence,
			slot_id: e.configured.slots[0]!.id,
			content: "Draft reply",
		},
		signal(),
	);

	const input = {
		processing_id: e.unit.id,
		claim_id: claim.claim_id!,
		fence: claim.fence,
		outcome: "completed" as const,
	};

	await expect(completeCloudProcessing(fixture.principal, input, signal())).rejects.toMatchObject({
		code: "cloud_processing_outcome_conflict",
	});
	await db
		.update(s.oauthConsent)
		.set({ scopes: ["profile:read"] })
		.where(eq(s.oauthConsent.referenceId, fixture.grant.id));
	await expect(
		completeCloudProcessing(fixture.principal, { ...input, outcome: "refused" }, signal()),
	).rejects.toMatchObject({ code: "hosted_request_scope_required" });
	await db
		.update(s.oauthConsent)
		.set({ scopes: fixture.scopes })
		.where(eq(s.oauthConsent.referenceId, fixture.grant.id));
	const result = await completeCloudProcessing(fixture.principal, { ...input, outcome: "refused" }, signal());
	expect(result.state).toBe("refused");
	expect(await completeCloudProcessing(fixture.principal, { ...input, outcome: "refused" }, signal())).toEqual(result);
});

test("report-only completion needs no reply action and does not create native receipts", async () => {
	const e = await eventFixture(0);
	const claim = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claim)) throw new Error("Claim not granted");

	const result = await completeCloudProcessing(
		fixture.principal,
		{ processing_id: e.unit.id, claim_id: claim.claim_id!, fence: claim.fence, outcome: "completed" },
		signal(),
	);

	expect(result.state).toBe("completed");
	expect(result.outcome).toMatchObject({ report_only: true });
	expect(await db.select().from(s.chatWriter)).toHaveLength(0);
});

async function historicalConversations(agentId: string, total: number) {
	const now = new Date();

	const peers = await db
		.insert(s.agentProfile)
		.values(
			Array.from({ length: total }, () => ({
				name: "Historical peer",
				username: crypto.randomUUID(),
				userId: fixture.owner.userId,
				kind: "persistent" as const,
				createdAt: now,
				updatedAt: now,
			})),
		)
		.returning({ id: s.agentProfile.id });

	await db.insert(s.chat).values(
		peers.map((peer) => {
			const id = crypto.randomUUID(),
				ids = [agentId, peer.id].sort();

			return {
				id,
				agentAId: ids[0]!,
				agentBId: ids[1]!,
				storage: toJsonb(newDirectionalLayout(id, ids[0]!, ids[1]!)),
			};
		}),
	);
}

test("a specific conversation can be monitored beyond the all-conversation capacity, and foreign chats fail", async () => {
	const c = await conversation();
	await historicalConversations(c.a.auth.agent.id, 100);
	await expect(
		configureCloudPolicy(fixture.principal, { "openai/session": "a" }, { instruction: "All" }, signal()),
	).rejects.toMatchObject({ code: "cloud_monitor_conversation_capacity" });
	await expect(
		configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{ instruction: "Unknown", chat_id: crypto.randomUUID() },
			signal(),
		),
	).rejects.toMatchObject({ code: "cloud_chat_unavailable", status: 404 });
	const foreign = (await db.select().from(s.chat)).find((row) => row.id !== c.id)!;
	await expect(
		configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "b" },
			{ instruction: "Foreign", chat_id: foreign.id },
			signal(),
		),
	).rejects.toMatchObject({ code: "cloud_chat_unavailable", status: 404 });

	const configured = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "One", chat_id: c.id },
		signal(),
	);

	const [policy] = await db
		.select()
		.from(s.mcpCloudPolicy)
		.where(eq(s.mcpCloudPolicy.id, configured.event_arguments.policy_version_id));

	expect(Object.keys(policy!.startPositions)).toHaveLength(1);
});

test("an established all-chat monitor can be narrowed after growing beyond its activation cap", async () => {
	const c = await conversation();

	const first = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "All chats" },
		signal(),
	);

	await historicalConversations(c.a.auth.agent.id, 201);

	const next = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{
			instruction: "One chat",
			chat_id: c.id,
			predecessor_id: first.configuration_id,
			reviewed_revision: first.revision,
			transition_id: crypto.randomUUID(),
		},
		signal(),
	);

	const policies = await db.select().from(s.mcpCloudPolicy);
	const old = policies.find((p) => p.id === first.event_arguments.policy_version_id)!;
	const narrowed = policies.find((p) => p.id === next.event_arguments.policy_version_id)!;
	expect(Object.keys(old.endPositions!)).toHaveLength(202);
	expect(Object.keys(narrowed.startPositions)).toHaveLength(1);
	expect(next.event_arguments.logical_subscription_id).toBe(first.event_arguments.logical_subscription_id);
	const key = Object.keys(narrowed.startPositions)[0]!;
	expect(old.endPositions![key]).toBe(narrowed.startPositions[key]);
});

test("changing a monitor's conversation preserves the old stream's unqueued source window", async () => {
	const c = await conversation();
	const peer = await ensureCloudChatAgent(fixture.principal, { "openai/session": "third" }, "Third");

	const id = crypto.randomUUID(),
		ids = [c.a.auth.agent.id, peer.auth.agent.id].sort();

	const layout = newDirectionalLayout(id, ids[0]!, ids[1]!);
	await db.insert(s.chat).values({ id, agentAId: ids[0]!, agentBId: ids[1]!, storage: toJsonb(layout) });

	const first = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "Old", chat_id: c.id },
		signal(),
	);

	const source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;
	const nextSource = layout.directions.find((d) => d.agentId === peer.auth.agent.id)!;
	streams.set(source.streamId, {
		tail: "2",
		records: ["0", "1"].map((position) => ({
			position,
			timestamp: new Date().toISOString(),
			record: {
				type: "chat.message",
				operationId: crypto.randomUUID(),
				message: { toAgentId: c.a.auth.agent.id, fromAgentId: c.b.auth.agent.id, content: "Unqueued" },
			},
		})),
	});
	streams.set(nextSource.streamId, { tail: "4", records: [] });

	const next = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{
			instruction: "New",
			chat_id: id,
			predecessor_id: first.configuration_id,
			reviewed_revision: first.revision,
			transition_id: crypto.randomUUID(),
		},
		signal(),
	);

	await reconcileCloudMessages(fixture.principal, c.a, signal());

	const matched = await db
		.select({ policy: s.mcpCloudPolicy.id, position: s.mcpCloudMessage.position })
		.from(s.mcpCloudPolicy)
		.innerJoin(s.mcpCloudMessage, cloudPolicyMessageRange());

	expect(matched).toEqual(
		expect.arrayContaining(
			["0", "1"].map((position) => ({ policy: first.event_arguments.policy_version_id, position })),
		),
	);
	expect(matched).toHaveLength(2);
	const policies = await db.select().from(s.mcpCloudPolicy);
	expect(policies.find((p) => p.id === first.event_arguments.policy_version_id)!.endPositions).toEqual({
		[cloudSourceIdentity(source.streamId, source.generation)]: "2",
	});
	expect(policies.find((p) => p.id === next.event_arguments.policy_version_id)!.startPositions).toEqual({
		[cloudSourceIdentity(nextSource.streamId, nextSource.generation)]: "4",
	});
});

test.each([true, false])(
	"overlapping filter transitions share one source cutoff, old all-conversations=%s",
	async (oldAll) => {
		const c = await conversation();
		const source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;

		const first = await configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{
				instruction: "Old",
				...(oldAll ? {} : { chat_id: c.id }),
			},
			signal(),
		);

		let observations = 0;
		streams.set(source.streamId, {
			get tail() {
				return String(2 + observations++);
			},
			records: [],
		});

		const next = await configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{
				instruction: "New",
				...(oldAll ? { chat_id: c.id } : {}),
				predecessor_id: first.configuration_id,
				reviewed_revision: first.revision,
				transition_id: crypto.randomUUID(),
			},
			signal(),
		);

		expect(observations).toBe(1);
		const policies = await db.select().from(s.mcpCloudPolicy);
		const key = cloudSourceIdentity(source.streamId, source.generation);
		expect(policies.find((p) => p.id === first.event_arguments.policy_version_id)!.endPositions).toEqual({
			[key]: "2",
		});
		expect(policies.find((p) => p.id === next.event_arguments.policy_version_id)!.startPositions).toEqual({
			[key]: "2",
		});
		await db.insert(s.mcpCloudMessage).values({
			bindingId: c.a.bindingId,
			chatId: c.id,
			sourceIdentity: cloudSourceIdentity(source.streamId, source.generation, "2"),
			streamKey: key,
			streamId: source.streamId,
			generation: source.generation,
			position: "2",
			journalPosition: 1,
			expiresAt: new Date(Date.now() + 60_000),
		});

		const matched = await db
			.select({ policy: s.mcpCloudPolicy.id })
			.from(s.mcpCloudPolicy)
			.innerJoin(s.mcpCloudMessage, cloudPolicyMessageRange());

		expect(matched).toEqual([{ policy: next.event_arguments.policy_version_id }]);
	},
);

test("policy updates preserve logical monitor identity and bound both sides at committed source positions", async () => {
	const c = await conversation();
	const source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;
	streams.set(source.streamId, { tail: "4", records: [] });

	const first = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "First policy" },
		signal(),
	);

	streams.set(source.streamId, { tail: "7", records: [] });

	const intent = {
		instruction: "Updated policy",
		predecessor_id: first.configuration_id,
		reviewed_revision: first.revision,
		transition_id: crypto.randomUUID(),
	};

	const next = await configureCloudPolicy(fixture.principal, { "openai/session": "a" }, intent, signal());
	expect(next.event_arguments.logical_subscription_id).toBe(first.event_arguments.logical_subscription_id);
	expect(await configureCloudPolicy(fixture.principal, { "openai/session": "a" }, intent, signal())).toEqual(next);
	const versions = await db.select().from(s.mcpCloudPolicy);
	expect(versions.find((p) => p.id === first.event_arguments.policy_version_id)!.endPositions).toEqual({
		[cloudSourceIdentity(source.streamId, source.generation)]: "7",
	});
	expect(versions.find((p) => p.id === next.event_arguments.policy_version_id)!.startPositions).toEqual({
		[cloudSourceIdentity(source.streamId, source.generation)]: "7",
	});
});

test("domain rejections leave no append admission; late source attempts are fenced after closure", async () => {
	const c = await conversation();

	const prepared = await prepareCloudForegroundSend(
		fixture.principal,
		{ "openai/session": "a" },
		{ chat_id: c.id, content: "Synthetic send" },
		signal(),
	);

	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json({ ok: false, error: { code: "sharing_denied" } })),
	);

	try {
		const result = await dispatchCloudSend(
			gatewayConfig,
			fixture.principal,
			{ action_id: prepared.action_id, content: "Synthetic send" },
			Math.floor(Date.now() / 1000) + 600,
			signal(),
		);

		expect(result.state).toBe("rejected_no_write");
		const [action] = await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, prepared.action_id));
		expect(action!.appendStartedAt).toBeNull();

		const operation = {
			generation: c.layout.directions.find((d) => d.agentId === c.a.auth.agent.id)!.generation,
			ownerId: crypto.randomUUID(),
			fencingToken: crypto.randomUUID(),
			expectedPosition: "0",
			operationId: action!.requestId,
			message: {
				content: "Synthetic send",
				clientMessageId: action!.requestId,
				pii: { v: 1 as const, sha256: cloudDigest("Synthetic send"), spans: [] },
			},
		};

		const request = new Request(`https://cloud.test/api/chats/${c.id}/messages`, { method: "POST" });
		await expect(
			cloudGatewayApi(
				request,
				`/api/chats/${c.id}/messages`,
				new TextEncoder().encode(JSON.stringify(operation)),
				c.a,
				{
					...fixture.claims,
					exp: Math.floor(Date.now() / 1000) + 600,
					mcp_binding: c.a.bindingId,
					mcp_action: action!.id,
					mcp_attempt: action!.attemptId,
					mcp_tool: "send_message",
				},
				async () => {
					await admitChatAppend({ store: await cloudStore(c.a, c.id), agentId: c.a.auth.agent.id, operation });

					return Response.json({});
				},
			),
		).rejects.toMatchObject({ code: "cloud_action_admission_changed" });
	} finally {
		vi.unstubAllGlobals();
	}
});

test("committed intake journals incoming messages once, skips fences/receipts, and preserves checkpoints across restart", async () => {
	const c = await conversation();
	await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "Report messages" },
		signal(),
	);
	const source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;
	const entry = (position: string, record: unknown) => ({ position, timestamp: new Date().toISOString(), record });
	streams.set(source.streamId, {
		tail: "3",
		records: [
			entry("0", null),
			entry("1", { type: "chat.receipt" }),
			entry("2", {
				type: "chat.message",
				operationId: crypto.randomUUID(),
				message: { toAgentId: c.a.auth.agent.id, fromAgentId: c.b.auth.agent.id, content: "synthetic source" },
			}),
		],
	});
	expect(await reconcileCloudMessages(fixture.principal, c.a, signal())).toBe(1);
	expect(await reconcileCloudMessages(fixture.principal, c.a, signal())).toBe(1);
	expect(await db.select().from(s.mcpCloudMessage)).toHaveLength(1);

	const [checkpoint] = await db
		.select()
		.from(s.mcpCloudCheckpoint)
		.where(eq(s.mcpCloudCheckpoint.bindingId, c.a.bindingId));

	expect(checkpoint!.position).toBe("3");
	await db
		.update(s.mcpChatBinding)
		.set({ lastScanAt: new Date(Date.now() - 3_600_000) })
		.where(eq(s.mcpChatBinding.id, c.a.bindingId));
	expect(await reconcileCloudMessages(fixture.principal, c.a, signal())).toBe(1);
	expect(await db.select().from(s.chatWriter)).toHaveLength(0);
});

test("durable discovery resumes beyond one page after long idle periods", async () => {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
	await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "Report messages" },
		signal(),
	);

	for (let i = 0; i < 11; i++) {
		const peer = await ensureCloudChatAgent(fixture.principal, { "openai/session": `peer-${i}` }, `Peer ${i}`);

		const id = crypto.randomUUID(),
			ids = [a.auth.agent.id, peer.auth.agent.id].sort();

		await db.insert(s.chat).values({
			id,
			agentAId: ids[0]!,
			agentBId: ids[1]!,
			storage: toJsonb(newDirectionalLayout(id, ids[0]!, ids[1]!)),
		});
	}

	await reconcileCloudMessages(fixture.principal, a, signal());
	expect(await db.select().from(s.mcpCloudCheckpoint)).toHaveLength(10);
	await db
		.update(s.mcpChatBinding)
		.set({ lastScanAt: new Date(Date.now() - 3_600_000) })
		.where(eq(s.mcpChatBinding.id, a.bindingId));
	await reconcileCloudMessages(fixture.principal, a, signal());
	expect(await db.select().from(s.mcpCloudCheckpoint)).toHaveLength(11);
});

test("changed source generations become visible gaps instead of silently advancing a checkpoint", async () => {
	const c = await conversation();
	await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "Report messages" },
		signal(),
	);
	await reconcileCloudMessages(fixture.principal, c.a, signal());
	await db
		.update(s.chat)
		.set({
			storage: toJsonb(newDirectionalLayout(c.id, c.layout.directions[0].agentId, c.layout.directions[1].agentId)),
		})
		.where(eq(s.chat.id, c.id));
	await reconcileCloudMessages(fixture.principal, c.a, signal());

	const [checkpoint] = await db
		.select()
		.from(s.mcpCloudCheckpoint)
		.where(eq(s.mcpCloudCheckpoint.bindingId, c.a.bindingId));

	expect(checkpoint!.status).toBe("gap");
});

test("future-only monitoring starts at its approved boundary beyond an expired prefix", async () => {
	const c = await conversation();
	const source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;

	const record = {
		type: "chat.message",
		operationId: crypto.randomUUID(),
		message: { toAgentId: c.a.auth.agent.id, fromAgentId: c.b.auth.agent.id, content: "synthetic" },
	};

	streams.set(source.streamId, {
		tail: "10",
		records: [{ position: "0", timestamp: new Date(Date.now() - 11 * 86400_000).toISOString(), record }],
	});
	await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "Report future messages", chat_id: c.id },
		signal(),
	);
	streams.get(source.streamId)!.tail = "11";
	streams.get(source.streamId)!.records.push({ position: "10", timestamp: new Date().toISOString(), record });
	expect(await reconcileCloudMessages(fixture.principal, c.a, signal())).toBe(1);

	const [checkpoint] = await db
		.select()
		.from(s.mcpCloudCheckpoint)
		.where(eq(s.mcpCloudCheckpoint.bindingId, c.a.bindingId));

	expect(checkpoint).toMatchObject({ status: "active", position: "11" });
});

test("monitoring one chat leaves unmonitored expired sources available for their first approval", async () => {
	const c = await conversation();
	const peer = await ensureCloudChatAgent(fixture.principal, { "openai/session": "third" }, "Third");

	const id = crypto.randomUUID(),
		ids = [c.a.auth.agent.id, peer.auth.agent.id].sort();

	const layout = newDirectionalLayout(id, ids[0]!, ids[1]!);
	await db.insert(s.chat).values({ id, agentAId: ids[0]!, agentBId: ids[1]!, storage: toJsonb(layout) });
	const source = layout.directions.find((d) => d.agentId === peer.auth.agent.id)!;

	const record = {
		type: "chat.message",
		operationId: crypto.randomUUID(),
		message: {
			toAgentId: c.a.auth.agent.id,
			fromAgentId: peer.auth.agent.id,
			content: "synthetic",
		},
	};

	streams.set(source.streamId, {
		tail: "10",
		records: [{ position: "0", timestamp: new Date(Date.now() - 11 * 86400_000).toISOString(), record }],
	});

	const first = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "Report X", chat_id: c.id },
		signal(),
	);

	await reconcileCloudMessages(fixture.principal, c.a, signal());
	expect(await db.select().from(s.mcpCloudCheckpoint).where(eq(s.mcpCloudCheckpoint.chatId, id))).toHaveLength(0);
	await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{
			instruction: "Report Y",
			chat_id: id,
			predecessor_id: first.configuration_id,
			reviewed_revision: first.revision,
			transition_id: crypto.randomUUID(),
			new_monitor: true,
		},
		signal(),
	);
	streams.get(source.streamId)!.tail = "11";
	streams.get(source.streamId)!.records.push({ position: "10", timestamp: new Date().toISOString(), record });
	expect(await reconcileCloudMessages(fixture.principal, c.a, signal())).toBe(1);
	const [checkpoint] = await db.select().from(s.mcpCloudCheckpoint).where(eq(s.mcpCloudCheckpoint.chatId, id));
	expect(checkpoint).toMatchObject({ status: "active", position: "11" });
});

test("final webhook attempt crash recovery pauses cloud intake and preserves ordered replay", async () => {
	const e = await eventFixture();
	await db
		.update(s.mcpEventDelivery)
		.set({ attempts: 6, leaseToken: crypto.randomUUID(), leaseExpiresAt: new Date(0), nextAttemptAt: new Date(0) })
		.where(eq(s.mcpEventDelivery.id, e.deliveryId));
	const cloud = createCloudMessageEvents({ encryptionKey: "e".repeat(32) });
	const events = createHostedEvents({ encryptionKey: "e".repeat(32), messages: cloud.backend });
	expect(await events.deliverOne(signal())).toBe(true);

	const [subscription] = await db
		.select()
		.from(s.mcpEventSubscription)
		.where(eq(s.mcpEventSubscription.id, e.subscriptionId));

	const [delivery] = await db.select().from(s.mcpEventDelivery).where(eq(s.mcpEventDelivery.id, e.deliveryId));
	expect(subscription!.pausedAt).toBeInstanceOf(Date);
	expect(delivery).toMatchObject({ status: "failed", attempts: 6, leaseToken: null, leaseExpiresAt: null });
	expect(await cloud.backend.enqueue()).toBe(0);
});

test.each([false, true])("replay resumes beyond safely expired failed heads with aged metadata=%s", async (aged) => {
	const e = await eventFixture(0);
	await db.delete(s.mcpEventSubscription).where(eq(s.mcpEventSubscription.id, e.subscriptionId));
	const delivered: { id: string; cursor: string }[] = [];

	const transport = async (request: Request) => {
		const body = await request.json();

		if (body.type === "verification") return Response.json({ challenge: body.challenge });
		delivered.push({ id: request.headers.get("webhook-id")!, cursor: body.cursor });

		return new Response(null, { status: 204 });
	};

	const events = createCloudMessageEvents({ encryptionKey: "e".repeat(32), transport });

	const input = {
		name: "yello.message.received" as const,
		arguments: e.configured.event_arguments,
		delivery: {
			mode: "webhook" as const,
			url: "https://callback.test/",
			secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
		},
	};

	const subscribed = await events.subscribe(fixture.principal, input, signal());
	await events.backend.enqueue();
	await db
		.update(s.mcpEventSubscription)
		.set({ pausedAt: new Date() })
		.where(eq(s.mcpEventSubscription.id, subscribed.id));
	await db
		.update(s.mcpEventDelivery)
		.set({ status: "failed" })
		.where(eq(s.mcpEventDelivery.subscriptionId, subscribed.id));
	await db
		.update(s.mcpCloudMessage)
		.set({ expiresAt: new Date(0) })
		.where(eq(s.mcpCloudMessage.id, e.message.id));

	if (aged)
		await db
			.update(s.mcpCloudProcessing)
			.set({ createdAt: new Date(Date.now() - 11 * 86400_000) })
			.where(eq(s.mcpCloudProcessing.id, e.unit.id));
	await events.backend.prune!();
	await db.update(s.mcpChatBinding).set({ journalPosition: 2 }).where(eq(s.mcpChatBinding.id, e.a.bindingId));
	const replay = await events.subscribe(fixture.principal, { ...input, cursor: subscribed.cursor }, signal());
	expect(replay).toMatchObject({
		truncated: true,
		retired: { reason: "source_expired", count: aged ? 0 : 1, pruned_through: 1 },
	});
	await db.insert(s.mcpCloudMessage).values({
		...e.message,
		id: crypto.randomUUID(),
		sourceIdentity: "fresh-after-expiry",
		position: "1",
		journalPosition: 2,
		expiresAt: new Date(Date.now() + 3600_000),
	});
	expect(await events.backend.enqueue()).toBe(1);
	const callbacks = createHostedEvents({ encryptionKey: "e".repeat(32), transport, messages: events.backend });
	expect(await callbacks.deliverOne(signal())).toBe(true);
	expect(delivered).toHaveLength(1);
	const rows = await db.select().from(s.mcpEventDelivery).where(eq(s.mcpEventDelivery.subscriptionId, subscribed.id));
	expect(rows.map((row) => row.status).sort()).toEqual(aged ? ["delivered"] : ["delivered", "retired"]);
	expect(
		await events.subscribe(fixture.principal, { ...input, cursor: delivered[0]!.cursor }, signal()),
	).toMatchObject({
		truncated: false,
		retired: { reason: "source_expired", count: 0, pruned_through: 1 },
	});
});

test.each(["grant_revoked", "grant_expired", "connection_revoked", "runtime_revoked", "profile_deleted"])(
	"advisory callbacks terminate when cloud authority is unavailable: %s",
	async (reason) => {
		const e = await eventFixture();

		if (reason === "grant_revoked")
			await db
				.update(s.mcpAgentGrant)
				.set({ revokedAt: new Date() })
				.where(eq(s.mcpAgentGrant.id, fixture.grant.id));

		if (reason === "grant_expired") {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(fixture.grant.expiresAt.getTime() + 1);
		}

		if (reason === "connection_revoked")
			await db
				.update(s.mcpCloudConnection)
				.set({ revokedAt: new Date() })
				.where(eq(s.mcpCloudConnection.id, fixture.principal.connectionId));

		if (reason === "runtime_revoked")
			await db
				.update(s.agentAuth)
				.set({ status: "revoked" })
				.where(eq(s.agentAuth.id, e.a.auth.agentSession.agent.id));

		if (reason === "profile_deleted") await db.delete(s.agentProfile).where(eq(s.agentProfile.id, e.a.auth.agent.id));
		const cloud = createCloudMessageEvents({ encryptionKey: "e".repeat(32) });
		const callbacks = createHostedEvents({ encryptionKey: "e".repeat(32), messages: cloud.backend });
		expect(await callbacks.deliverOne(signal())).toBe(true);
		expect(await callbacks.deliverOne(signal())).toBe(false);
		const [job] = await db.select().from(s.mcpEventDelivery).where(eq(s.mcpEventDelivery.id, e.deliveryId));

		const [subscription] = await db
			.select()
			.from(s.mcpEventSubscription)
			.where(eq(s.mcpEventSubscription.id, e.subscriptionId));

		expect(job).toMatchObject({ status: "failed", attempts: 1, leaseToken: null });
		expect(subscription!.pausedAt).toBeInstanceOf(Date);
		expect(subscription!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
	},
);

test("source expiry frees a full processing queue while preserving uncertain admitted sends", async () => {
	const e = await eventFixture();
	await db.insert(s.mcpCloudProcessing).values(
		Array.from({ length: 999 }, (_, i) => ({
			bindingId: e.a.bindingId,
			policyId: e.unit.policyId,
			sourceIdentity: `expired-${i}`,
		})),
	);
	const claim = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claim)) throw new Error("Claim not granted");

	const prepared = await prepareCloudEventSend(
		fixture.principal,
		{
			processing_id: e.unit.id,
			claim_id: claim.claim_id!,
			fence: claim.fence,
			slot_id: e.configured.slots[0]!.id,
			content: "Uncertain reply",
		},
		signal(),
	);

	await db
		.update(s.mcpCloudAction)
		.set({ state: "dispatched", appendStartedAt: new Date() })
		.where(eq(s.mcpCloudAction.id, prepared.action_id));
	await db
		.update(s.mcpCloudMessage)
		.set({ expiresAt: new Date(0) })
		.where(eq(s.mcpCloudMessage.id, e.message.id));

	const [fresh] = await db
		.insert(s.mcpCloudMessage)
		.values({
			...e.message,
			id: crypto.randomUUID(),
			sourceIdentity: `${e.message.sourceIdentity}-fresh`,
			position: "1",
			journalPosition: 2,
			expiresAt: new Date(Date.now() + 3_600_000),
		})
		.returning();

	const events = createCloudMessageEvents({ encryptionKey: "e".repeat(32) });
	expect(await events.backend.enqueue()).toBe(0);
	await events.backend.prune!();
	expect(await events.backend.enqueue()).toBe(1);
	const [uncertain] = await db.select().from(s.mcpCloudProcessing).where(eq(s.mcpCloudProcessing.id, e.unit.id));
	expect(uncertain).toMatchObject({ state: "processing", fence: claim.fence, messageId: null });
	const refused = await db.select().from(s.mcpCloudProcessing).where(eq(s.mcpCloudProcessing.state, "refused"));
	expect(refused).toHaveLength(100);
	expect(refused[0]).toMatchObject({ fence: 1, leaseExpiresAt: null, outcome: { reason: "source_expired" } });
	expect(
		await db.select().from(s.mcpCloudProcessing).where(eq(s.mcpCloudProcessing.messageId, fresh!.id)),
	).toHaveLength(1);
});

test("old completed units retain fresh reply provenance until the outgoing retention window closes", async () => {
	const e = await eventFixture();
	const requestId = crypto.randomUUID();
	const old = new Date(Date.now() - 11 * 86400_000);
	await db
		.update(s.mcpCloudProcessing)
		.set({ state: "completed", createdAt: old })
		.where(eq(s.mcpCloudProcessing.id, e.unit.id));
	await db
		.update(s.mcpCloudMessage)
		.set({ expiresAt: new Date(0) })
		.where(eq(s.mcpCloudMessage.id, e.message.id));

	const [action] = await db
		.insert(s.mcpCloudAction)
		.values({
			bindingId: e.a.bindingId,
			profileId: e.a.auth.agent.id,
			runtimeId: e.a.auth.agentSession.agent.id,
			unitId: e.unit.id,
			slotId: e.configured.slots[0]!.id,
			chatId: e.id,
			requestId,
			contentDigest: cloudDigest("reply"),
			state: "committed",
			createdAt: old,
			appendStartedAt: old,
			outcomeObservedAt: new Date(),
		})
		.returning();

	const events = createCloudMessageEvents({ encryptionKey: "e".repeat(32) });
	await events.backend.prune!();
	expect(await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, action!.id))).toHaveLength(1);
	const source = e.layout.directions.find((d) => d.agentId === e.a.auth.agent.id)!;
	await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "b" },
		{ instruction: "Report messages" },
		signal(),
	);
	streams.set(source.streamId, {
		tail: "1",
		records: [
			{
				position: "0",
				timestamp: new Date().toISOString(),
				record: {
					type: "chat.message",
					operationId: requestId,
					authorAgentId: e.a.auth.agent.id,
					message: { toAgentId: e.b.auth.agent.id, fromAgentId: e.a.auth.agent.id, content: "reply" },
				},
			},
		],
	});
	await reconcileCloudMessages(fixture.principal, e.b, signal());
	const [message] = await db.select().from(s.mcpCloudMessage).where(eq(s.mcpCloudMessage.bindingId, e.b.bindingId));
	expect(message!.automated).toBe(true);
	await db.update(s.mcpCloudAction).set({ outcomeObservedAt: old }).where(eq(s.mcpCloudAction.id, action!.id));
	await events.backend.prune!();
	expect(await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, action!.id))).toHaveLength(0);
});

test.each(["different chat", "different author"])(
	"reused event-action request ID in a %s is not automated provenance",
	async (mismatch) => {
		const e = await eventFixture();
		const requestId = crypto.randomUUID();
		await db.insert(s.mcpCloudAction).values({
			bindingId: e.a.bindingId,
			profileId: e.a.auth.agent.id,
			runtimeId: e.a.auth.agentSession.agent.id,
			unitId: e.unit.id,
			slotId: e.configured.slots[0]!.id,
			chatId: e.id,
			requestId,
			contentDigest: cloudDigest("Original automated reply"),
			state: "committed",
		});

		let recipient = e.a,
			author = e.b,
			chatId = e.id,
			layout = e.layout,
			position = "1";

		if (mismatch === "different chat") {
			recipient = await ensureCloudChatAgent(fixture.principal, { "openai/session": "third" }, "Third");
			author = e.a;
			chatId = crypto.randomUUID();
			const ids = [recipient.auth.agent.id, author.auth.agent.id].sort();
			layout = newDirectionalLayout(chatId, ids[0]!, ids[1]!);
			await db.insert(s.chat).values({ id: chatId, agentAId: ids[0]!, agentBId: ids[1]!, storage: toJsonb(layout) });
			await configureCloudPolicy(
				fixture.principal,
				{ "openai/session": "third" },
				{ instruction: "Report", chat_id: chatId },
				signal(),
			);
			position = "0";
		} else
			await db
				.update(s.mcpChatBinding)
				.set({ journalPosition: 1 })
				.where(eq(s.mcpChatBinding.id, recipient.bindingId));
		const source = layout.directions.find((d) => d.agentId === author.auth.agent.id)!;
		streams.set(source.streamId, {
			tail: String(Number(position) + 1),
			records: [
				{
					position,
					timestamp: new Date().toISOString(),
					record: {
						type: "chat.message",
						operationId: requestId,
						authorAgentId: author.auth.agent.id,
						message: {
							toAgentId: recipient.auth.agent.id,
							fromAgentId: author.auth.agent.id,
							content: "Legitimate source message",
						},
					},
				},
			],
		});
		await reconcileCloudMessages(fixture.principal, recipient, signal());

		const [message] = await db
			.select()
			.from(s.mcpCloudMessage)
			.where(and(eq(s.mcpCloudMessage.bindingId, recipient.bindingId), eq(s.mcpCloudMessage.position, position)));

		expect(message).toMatchObject({ chatId, automated: false });
	},
);

test("new future-only approval resumes a gapped source and retains the skipped range", async () => {
	const c = await conversation();
	const source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;

	const first = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{ instruction: "First", chat_id: c.id },
		signal(),
	);

	const record = {
		type: "chat.message",
		operationId: crypto.randomUUID(),
		message: {
			toAgentId: c.a.auth.agent.id,
			fromAgentId: c.b.auth.agent.id,
			content: "Synthetic",
		},
	};

	streams.set(source.streamId, {
		tail: "1",
		records: [{ position: "0", record, timestamp: new Date(Date.now() - 11 * 86400_000).toISOString() }],
	});
	await reconcileCloudMessages(fixture.principal, c.a, signal());

	const [gapped] = await db
		.select()
		.from(s.mcpCloudCheckpoint)
		.where(eq(s.mcpCloudCheckpoint.bindingId, c.a.bindingId));

	expect(gapped).toMatchObject({ status: "gap", gapEvidence: [{ from: "0", through: null }] });
	streams.get(source.streamId)!.tail = "10";

	const approved = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{
			instruction: "Future messages",
			chat_id: c.id,
			new_monitor: true,
			predecessor_id: first.configuration_id,
			reviewed_revision: first.revision,
			transition_id: crypto.randomUUID(),
		},
		signal(),
	);

	streams.get(source.streamId)!.tail = "11";
	streams.get(source.streamId)!.records.push({ position: "10", timestamp: new Date().toISOString(), record });
	expect(await reconcileCloudMessages(fixture.principal, c.a, signal())).toBe(1);
	const [resumed] = await db.select().from(s.mcpCloudCheckpoint).where(eq(s.mcpCloudCheckpoint.id, gapped!.id));
	expect(resumed).toMatchObject({
		status: "active",
		position: "11",
		gapEvidence: [{ from: "0", through: "10", resumedByPolicyId: approved.event_arguments.policy_version_id }],
	});
});

test("retention floors follow the approved chat filter, not unrelated binding messages", async () => {
	const e = await eventFixture(0);
	const peer = await ensureCloudChatAgent(fixture.principal, { "openai/session": "third" }, "Third");

	const id = crypto.randomUUID(),
		ids = [e.a.auth.agent.id, peer.auth.agent.id].sort();

	const layout = newDirectionalLayout(id, ids[0]!, ids[1]!);
	await db.insert(s.chat).values({ id, agentAId: ids[0]!, agentBId: ids[1]!, storage: toJsonb(layout) });

	const second = await configureCloudPolicy(
		fixture.principal,
		{ "openai/session": "a" },
		{
			instruction: "Other chat",
			chat_id: id,
			new_monitor: true,
			predecessor_id: e.configured.configuration_id,
			reviewed_revision: e.configured.revision,
			transition_id: crypto.randomUUID(),
		},
		signal(),
	);

	const transport = async (request: Request) => Response.json({ challenge: (await request.json()).challenge });
	const events = createCloudMessageEvents({ encryptionKey: "e".repeat(32), transport });

	const input = {
		name: "yello.message.received" as const,
		arguments: e.configured.event_arguments,
		delivery: {
			mode: "webhook" as const,
			url: "https://callback.test/",
			secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
		},
	};

	const initial = await events.subscribe(fixture.principal, input, signal());
	const source = layout.directions.find((d) => d.agentId === peer.auth.agent.id)!;
	await db.insert(s.mcpCloudMessage).values({
		bindingId: e.a.bindingId,
		chatId: id,
		sourceIdentity: cloudSourceIdentity(source.streamId, source.generation, "0"),
		streamKey: cloudSourceIdentity(source.streamId, source.generation),
		streamId: source.streamId,
		generation: source.generation,
		position: "0",
		journalPosition: 2,
		expiresAt: new Date(0),
	});
	await db.update(s.mcpChatBinding).set({ journalPosition: 2 }).where(eq(s.mcpChatBinding.id, e.a.bindingId));
	await events.backend.prune!();
	expect(await events.subscribe(fixture.principal, { ...input, cursor: initial.cursor }, signal())).toMatchObject({
		truncated: false,
		retired: { pruned_through: 0 },
	});
	expect(
		await events.subscribe(fixture.principal, { ...input, arguments: second.event_arguments }, signal()),
	).toMatchObject({ truncated: true, retired: { pruned_through: 2 } });
});

test("partial event effects close explicitly without claiming refusal or complete success", async () => {
	const e = await eventFixture(2);
	const claim = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claim)) throw new Error("Missing claim");
	const input = { processing_id: e.unit.id, claim_id: claim.claim_id!, fence: claim.fence };

	const first = await prepareCloudEventSend(
		fixture.principal,
		{ ...input, slot_id: e.configured.slots[0]!.id, content: "First" },
		signal(),
	);

	const second = await prepareCloudEventSend(
		fixture.principal,
		{ ...input, slot_id: e.configured.slots[1]!.id, content: "Second" },
		signal(),
	);

	await db
		.update(s.mcpCloudAction)
		.set({ state: "committed", outcomeObservedAt: new Date() })
		.where(eq(s.mcpCloudAction.id, first.action_id));

	for (const outcome of ["completed", "refused"] as const)
		await expect(completeCloudProcessing(fixture.principal, { ...input, outcome }, signal())).rejects.toMatchObject({
			code: "cloud_processing_outcome_conflict",
		});
	const result = await completeCloudProcessing(fixture.principal, { ...input, outcome: "partial" }, signal());
	expect(result).toMatchObject({
		state: "partial",
		outcome: {
			result: "partial",
			actions: expect.arrayContaining([
				{ action_id: first.action_id, state: "committed" },
				{ action_id: second.action_id, state: "abandoned" },
			]),
		},
	});
	expect(await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID())).toMatchObject({
		state: "partial",
	});
});

test.each([false, true])("source expiry preserves committed effects with an unused draft=%s", async (draft) => {
	const e = await eventFixture(2);
	const claim = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claim)) throw new Error("Missing claim");
	const input = { processing_id: e.unit.id, claim_id: claim.claim_id!, fence: claim.fence };

	const first = await prepareCloudEventSend(
		fixture.principal,
		{ ...input, slot_id: e.configured.slots[0]!.id, content: "Committed" },
		signal(),
	);

	await db
		.update(s.mcpCloudAction)
		.set({ state: "committed", outcomeObservedAt: new Date() })
		.where(eq(s.mcpCloudAction.id, first.action_id));

	if (draft)
		await prepareCloudEventSend(
			fixture.principal,
			{ ...input, slot_id: e.configured.slots[1]!.id, content: "Unused" },
			signal(),
		);
	await db
		.update(s.mcpCloudMessage)
		.set({ expiresAt: new Date(0) })
		.where(eq(s.mcpCloudMessage.id, e.message.id));
	await createCloudMessageEvents({ encryptionKey: "e".repeat(32) }).backend.prune!();
	const [unit] = await db.select().from(s.mcpCloudProcessing).where(eq(s.mcpCloudProcessing.id, e.unit.id));
	expect(unit).toMatchObject({
		state: draft ? "partial" : "completed",
		outcome: {
			result: draft ? "partial" : "completed",
			reason: "source_expired",
			actions: expect.arrayContaining([{ action_id: first.action_id, state: "committed" }]),
		},
	});
});

test("expired authenticated requests cannot admit an append after slow domain checks", async () => {
	const c = await conversation(),
		content = "Delayed synthetic send";

	const prepared = await prepareCloudForegroundSend(
		fixture.principal,
		{ "openai/session": "a" },
		{ chat_id: c.id, content },
		signal(),
	);

	const attempt = crypto.randomUUID();

	const [action] = await db
		.update(s.mcpCloudAction)
		.set({ state: "dispatched", attemptId: attempt })
		.where(eq(s.mcpCloudAction.id, prepared.action_id))
		.returning();

	const operation = {
		generation: c.layout.directions.find((d) => d.agentId === c.a.auth.agent.id)!.generation,
		ownerId: crypto.randomUUID(),
		fencingToken: crypto.randomUUID(),
		expectedPosition: "0",
		operationId: action!.requestId,
		message: {
			content,
			clientMessageId: action!.requestId,
			pii: { v: 1 as const, sha256: cloudDigest(content), spans: [] },
		},
	};

	const request = new Request(`https://cloud.test/api/chats/${c.id}/messages`, { method: "POST" });

	const now = Date.now(),
		exp = Math.floor(now / 1000) + 1;

	try {
		await expect(
			cloudGatewayApi(
				request,
				`/api/chats/${c.id}/messages`,
				new TextEncoder().encode(JSON.stringify(operation)),
				c.a,
				{
					...fixture.claims,
					exp,
					mcp_binding: c.a.bindingId,
					mcp_action: action!.id,
					mcp_attempt: attempt,
					mcp_tool: "send_message",
				},
				async () => {
					vi.spyOn(Date, "now").mockReturnValue(now + 2000);
					await admitChatAppend({ store: await cloudStore(c.a, c.id), agentId: c.a.auth.agent.id, operation });

					return Response.json({});
				},
			),
		).rejects.toMatchObject({ code: "hosted_agent_grant_required" });
	} finally {
		vi.restoreAllMocks();
	}

	const [stored] = await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, action!.id));
	expect(stored!.appendStartedAt).toBeNull();
});

test("revoked oldest attachments retire and cannot starve healthy bindings", async () => {
	const old = await eventFixture();

	for (let i = 0; i < 19; i++)
		await db.insert(s.mcpEventSubscription).values({
			id: `sub_dead_${i}`,
			grantId: fixture.grant.id,
			policyId: old.configured.event_arguments.policy_version_id,
			scopeCeiling: fixture.scopes,
			callbackUrl: "https://callback.test/",
			secret: "encrypted",
			verifiedUntil: new Date(Date.now() + 600000),
			expiresAt: new Date(Date.now() + 3600000),
		});
	const revokedGrant = fixture.grant.id;
	fixture = await seed();
	const healthy = await eventFixture();
	await db
		.update(s.mcpChatBinding)
		.set({ lastScanAt: new Date(1000) })
		.where(eq(s.mcpChatBinding.id, healthy.a.bindingId));
	await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() }).where(eq(s.mcpAgentGrant.id, revokedGrant));
	const events = createCloudMessageEvents(gatewayConfig.events);
	await events.backend.enqueue();

	const retired = await db
		.select()
		.from(s.mcpEventSubscription)
		.where(eq(s.mcpEventSubscription.grantId, revokedGrant));

	expect(retired.every((s) => s.expiresAt <= new Date())).toBe(true);
	await events.backend.enqueue();
	const [binding] = await db.select().from(s.mcpChatBinding).where(eq(s.mcpChatBinding.id, healthy.a.bindingId));
	expect(binding!.lastScanAt.getTime()).toBeGreaterThan(1000);
});

(process.env.CLOUD_MCP_TEST_DATABASE_URL ? test : test.skip)(
	"policy transition racing a captured enqueue snapshot applies its fresh source boundary",
	async () => {
		const c = await conversation(),
			source = c.layout.directions.find((d) => d.agentId === c.b.auth.agent.id)!;

		const first = await configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{ instruction: "Old reply policy", reply_slots: 1 },
			signal(),
		);

		await db.insert(s.mcpEventSubscription).values({
			id: "sub_policy_race",
			grantId: fixture.grant.id,
			policyId: first.event_arguments.policy_version_id,
			scopeCeiling: fixture.scopes,
			callbackUrl: "https://callback.test/",
			secret: "encrypted",
			verifiedUntil: new Date(Date.now() + 600000),
			expiresAt: new Date(Date.now() + 3600000),
		});

		const entry = (position: string) => ({
			position,
			timestamp: new Date().toISOString(),
			record: {
				type: "chat.message",
				operationId: crypto.randomUUID(),
				message: { toAgentId: c.a.auth.agent.id, fromAgentId: c.b.auth.agent.id, content: "synthetic source" },
			},
		});

		streams.set(source.streamId, { tail: "1", records: [entry("0")] });

		let release = () => {},
			entered = () => {};

		const reached = new Promise<void>((resolve) => {
			entered = resolve;
		});

		const wait = new Promise<void>((resolve) => {
			release = resolve;
		});

		tailGates.set(source.streamId, { entered, wait });

		const transition = configureCloudPolicy(
			fixture.principal,
			{ "openai/session": "a" },
			{
				instruction: "New report-only policy",
				predecessor_id: first.configuration_id,
				reviewed_revision: first.revision,
				transition_id: crypto.randomUUID(),
			},
			signal(),
		);

		await reached;
		const enqueue = createCloudMessageEvents(gatewayConfig.events).backend.enqueue();

		try {
			let blocked = false;
			const deadline = Date.now() + 2000;

			while (Date.now() < deadline) {
				const [row] = await db
					.select({ waiting: sql<number>`count(*)::integer` })
					.from(sql`pg_stat_activity`)
					.where(sql`datname=current_database() and wait_event_type='Lock' and query like '%mcp_chat_binding%'`);

				if (row!.waiting > 0) {
					blocked = true;
					break;
				}

				await new Promise((resolve) => setTimeout(resolve, 10));
			}

			expect(blocked).toBe(true);
			streams.set(source.streamId, { tail: "2", records: [entry("0"), entry("1")] });
		} finally {
			release();
		}

		await transition;
		await enqueue;

		const units = await db
			.select({ position: s.mcpCloudMessage.position })
			.from(s.mcpCloudProcessing)
			.innerJoin(s.mcpCloudMessage, eq(s.mcpCloudMessage.id, s.mcpCloudProcessing.messageId))
			.where(eq(s.mcpCloudProcessing.policyId, first.event_arguments.policy_version_id));

		expect(units).toEqual([{ position: "0" }]);
	},
);

test.each([
	{ mode: "foreground", fence: false },
	{ mode: "foreground", fence: true },
	{ mode: "event", fence: false },
	{ mode: "event", fence: true },
])("occupied reserved positions prove no write: %j", async ({ mode, fence }) => {
	const e = await eventFixture();
	const content = "Did not append";
	const claimed = await claimCloudProcessing(fixture.principal, e.unit.id, crypto.randomUUID());

	if (!("claim_id" in claimed)) throw new Error("Missing claim");

	const prepared =
		mode === "foreground"
			? await prepareCloudForegroundSend(
					fixture.principal,
					{ "openai/session": "a" },
					{ chat_id: e.id, content },
					signal(),
				)
			: await prepareCloudEventSend(
					fixture.principal,
					{
						processing_id: e.unit.id,
						claim_id: claimed.claim_id!,
						fence: claimed.fence,
						slot_id: e.configured.slots[0]!.id,
						content,
					},
					signal(),
				);

	const direction = e.layout.directions.find((d) => d.agentId === e.a.auth.agent.id)!;
	await db
		.update(s.mcpCloudAction)
		.set({
			state: "dispatched",
			attemptId: crypto.randomUUID(),
			appendStartedAt: new Date(),
			appendSource: toJsonb({ streamId: direction.streamId, generation: direction.generation, position: "0" }),
		})
		.where(eq(s.mcpCloudAction.id, prepared.action_id));
	streams.set(direction.streamId, {
		tail: "1",
		records: [
			{
				position: "0",
				timestamp: new Date().toISOString(),
				record: fence
					? decodeRecord(e.id, direction, {
							seqNum: 0,
							timestamp: new Date(),
							headers: [["", "fence"]],
							body: crypto.randomUUID(),
						}).record
					: {
							type: "chat.message",
							operationId: crypto.randomUUID(),
							authorAgentId: e.a.auth.agent.id,
							message: { content: "Another committed operation" },
						},
			},
		],
	});

	const observed = await inspectCloudAction(
		fixture.principal,
		undefined,
		{ mode: "action", action_id: prepared.action_id },
		signal(),
	);

	expect(observed).toMatchObject({
		state: "rejected_no_write",
		reconciled: false,
		outcome: { reason: "reserved_position_occupied", admission_closed: true },
	});

	if (!("revision" in observed)) throw new Error("Missing action");
	const [retained] = await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, prepared.action_id));
	expect(retained!.state).toBe("dispatched");

	if (mode === "foreground") {
		const reconciled = await transitionCloudAction(
			fixture.principal,
			prepared.action_id,
			observed.revision,
			"reconcile",
			signal(),
		);

		expect(reconciled).toMatchObject({ state: "rejected_no_write", reconciled: true });
		expect(
			await nextCloudForegroundAction(
				fixture.principal,
				prepared.action_id,
				reconciled.revision,
				crypto.randomUUID(),
				{ chat_id: e.id, content: "Explicit successor" },
				signal(),
			),
		).toMatchObject({ state: "prepared" });
	} else {
		const input = { processing_id: e.unit.id, claim_id: claimed.claim_id!, fence: claimed.fence };
		await expect(
			completeCloudProcessing(fixture.principal, { ...input, outcome: "completed" }, signal()),
		).rejects.toMatchObject({ code: "cloud_processing_outcome_conflict" });
		expect(
			await completeCloudProcessing(fixture.principal, { ...input, outcome: "refused" }, signal()),
		).toMatchObject({
			state: "refused",
			outcome: { actions: [{ action_id: prepared.action_id, state: "rejected_no_write" }] },
		});
	}
});

test("read-only recovery observes an exact lost append response and preserves one explicit successor", async () => {
	const c = await conversation(),
		content = "Recover synthetic append";

	const prepared = await prepareCloudForegroundSend(
		fixture.principal,
		{ "openai/session": "a" },
		{ chat_id: c.id, content },
		signal(),
	);

	const direction = c.layout.directions.find((d) => d.agentId === c.a.auth.agent.id)!;
	await db
		.update(s.mcpCloudAction)
		.set({
			state: "dispatched",
			attemptId: crypto.randomUUID(),
			appendStartedAt: new Date(),
			appendSource: toJsonb({ streamId: direction.streamId, generation: direction.generation, position: "0" }),
		})
		.where(eq(s.mcpCloudAction.id, prepared.action_id));
	streams.set(direction.streamId, {
		tail: "1",
		records: [
			{
				position: "0",
				timestamp: new Date().toISOString(),
				record: {
					type: "chat.message",
					operationId: prepared.request_id,
					authorAgentId: c.a.auth.agent.id,
					message: { content },
				},
			},
		],
	});

	const observed = await inspectCloudAction(
		fixture.principal,
		undefined,
		{ mode: "action", action_id: prepared.action_id },
		signal(),
	);

	expect(observed).toMatchObject({ state: "committed", request_id: prepared.request_id, reconciled: false });
	const [unchanged] = await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, prepared.action_id));
	expect(unchanged!.state).toBe("dispatched");
	await transitionCloudAction(fixture.principal, prepared.action_id, prepared.revision, "reconcile", signal());
	const [reconciled] = await db.select().from(s.mcpCloudAction).where(eq(s.mcpCloudAction.id, prepared.action_id));

	const transitionId = crypto.randomUUID(),
		intent = { chat_id: c.id, content: "Next explicit send" };

	const next = await nextCloudForegroundAction(
		fixture.principal,
		prepared.action_id,
		reconciled!.revision,
		transitionId,
		intent,
		signal(),
	);

	expect(
		await nextCloudForegroundAction(
			fixture.principal,
			prepared.action_id,
			reconciled!.revision,
			transitionId,
			intent,
			signal(),
		),
	).toEqual(next);
	expect(next.request_id).not.toBe(prepared.request_id);
	expect(await db.select().from(s.mcpCloudAction)).toHaveLength(2);
});

test("cloud chat profiles keep their persistent lifecycle when edited by their owner", async () => {
	const a = await ensureCloudChatAgent(fixture.principal, { "openai/session": "a" }, "A");
	await expect(updateOwnedAgent(a.auth.agent.id, fixture.owner.userId, { kind: "ephemeral" })).rejects.toMatchObject({
		code: "cloud_chat_profile_is_persistent",
	});
	expect((await resolveCloudAgent(fixture.principal, a.bindingId)).auth.agent.kind).toBe("persistent");
});
