import * as schema from "@server/db/schema";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	makeAgent,
	makeContactEdge,
	makeContactRequest,
	makeHuman,
	makeOrg,
	makePersonalAgent,
} from "../helpers/test-db";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

let currentUser: { id: string; role?: string | null } = { id: "unset" };
let currentAgentSession: unknown = null;
let capabilityAllowed = true;
const mockAppendChatControlEvent = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: vi.fn(() => capabilityAllowed),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set("agentSession", currentAgentSession);
		await next();
	}),
}));
vi.mock("@server/features/chat/s2-chat", () => ({
	appendChatControlEvent: (...args: unknown[]) => mockAppendChatControlEvent(...(args as [])),
}));

const appPromise = import("@server/api/contacts").then((module) => new Hono().route("/contacts", module.default));
const contactRequestsAppPromise = import("@server/api/contact-requests").then((module) => module.default);
const relationshipServicePromise = import("@server/features/contacts/contact-relationships");
const presenceServicePromise = import("@server/features/chat/presence");

function normalizeContactPath(path: string) {
	const match = path.match(/^\/([^/?]+)\/contacts(?:\/([^?]+))?(.*)$/);
	if (!match) return path;
	const [, agentUserId, contactAgentUserId, query] = match;
	const separator = query ? (query.startsWith("?") ? "&" : "?") : "?";
	const actingQuery = `agentUserId=${encodeURIComponent(agentUserId)}`;
	return contactAgentUserId
		? `/contacts/${contactAgentUserId}${query ? `${query}${separator}${actingQuery}` : `?${actingQuery}`}`
		: `/contacts?${actingQuery}${query ? `&${query.slice(1)}` : ""}`;
}

async function get(path: string) {
	return (await appPromise).request(normalizeContactPath(path));
}

async function remove(path: string) {
	return (await appPromise).request(normalizeContactPath(path), { method: "DELETE" });
}

async function patchContact(path: string, body: Record<string, unknown>) {
	const normalizedPath = normalizeContactPath(path);
	const match = path.match(/^\/([^/?]+)\/contacts\//);
	const requestBody = match && body.agentUserId === undefined ? { ...body, agentUserId: match[1] } : body;
	return (await appPromise).request(normalizedPath, {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(requestBody),
	});
}

async function postContactRequest(path: string, body: Record<string, unknown> = {}) {
	const transition = path.match(/^\/([^/]+)\/(accept|reject)$/);
	const requestPath = transition ? `/${transition[1]}` : path;
	const requestBody = transition ? { ...body, status: transition[2] === "accept" ? "accepted" : "rejected" } : body;
	return (await contactRequestsAppPromise).request(requestPath, {
		method: transition ? "PATCH" : "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(requestBody),
	});
}

describe("contacts resource (integration)", () => {
	let db: Awaited<typeof testDbPromise>["db"];

	beforeEach(async () => {
		db = (await testDbPromise).db;
		currentAgentSession = null;
		capabilityAllowed = true;
		mockAppendChatControlEvent.mockClear();
	});

	async function setupPair() {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		const humanA = await makeHuman(db, orgA.id, "owner");
		const humanB = await makeHuman(db, orgB.id, "owner");
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		const [userAId, userBId] = [agentA.user.id, agentB.user.id].sort();
		await db.insert(schema.contactRelationship).values({
			id: crypto.randomUUID(),
			userAId,
			userBId,
			generation: 1,
			status: "active",
		});
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
			respondedAt: new Date(),
		});
		return { orgA, orgB, agentA, agentB, humanA, humanB, request };
	}

	it("lists only a managed source graph with query and opaque cursor pagination", async () => {
		const { agentA, agentB, humanA, orgB } = await setupPair();
		const orgC = await makeOrg(db);
		const agentC = await makeAgent(db, orgC.id, { name: "Needle Agent", username: "needle" });
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentC.user.id });
		await makeContactEdge(db, { agentUserId: agentC.user.id, contactUserId: agentA.user.id });
		const [userAId, userCId] = [agentA.user.id, agentC.user.id].sort();
		await db.insert(schema.contactRelationship).values({
			id: crypto.randomUUID(),
			userAId,
			userBId: userCId,
			generation: 1,
			status: "active",
		});

		currentUser = humanA.user;
		const queried = await get(`/${agentA.user.id}/contacts?q=needle`);
		expect(queried.status).toBe(200);
		const queriedBody = await queried.json();
		expect(queriedBody.data).toHaveLength(1);
		expect(queriedBody.data[0]).toMatchObject({
			contactAgentUserId: agentC.user.id,
			available: true,
			peer: { handle: `${orgC.slug}/needle`, owner: { type: "organization", organizationId: orgC.id } },
		});
		expect(queriedBody.data[0].peer.owner).not.toHaveProperty("handle");
		expect(queriedBody.page).toEqual({ cursor: null, hasMore: false });

		const first = await get(`/${agentA.user.id}/contacts?limit=1`);
		const firstBody = await first.json();
		expect(firstBody.data).toHaveLength(1);
		expect(firstBody.page).toMatchObject({ cursor: expect.any(String), hasMore: true });
		const second = await get(
			`/${agentA.user.id}/contacts?limit=1&cursor=${encodeURIComponent(firstBody.page.cursor)}`,
		);
		const secondBody = await second.json();
		expect(secondBody.data).toHaveLength(1);
		expect(secondBody.data[0].contactAgentUserId).not.toBe(firstBody.data[0].contactAgentUserId);
		expect(secondBody.page).toEqual({ cursor: null, hasMore: false });

		const unmanaged = await get(`/${agentB.user.id}/contacts`);
		expect(unmanaged.status).toBe(403);
		expect(orgB.id).not.toBe(orgC.id);
	});

	it("normalizes and stores tags on only the calling side of a contact edge", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		currentUser = humanA.user;

		const response = await patchContact(`/${agentA.user.id}/contacts/${agentB.user.id}`, {
			tags: [" Travel ", "TRAVEL", "planning", "foo-bar"],
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ tags: ["travel", "planning", "foo-bar"] });

		const [sourceEdge] = await db
			.select()
			.from(schema.agentContact)
			.where(
				and(
					eq(schema.agentContact.agentUserId, agentA.user.id),
					eq(schema.agentContact.contactUserId, agentB.user.id),
				),
			);
		const [reciprocalEdge] = await db
			.select()
			.from(schema.agentContact)
			.where(
				and(
					eq(schema.agentContact.agentUserId, agentB.user.id),
					eq(schema.agentContact.contactUserId, agentA.user.id),
				),
			);
		expect(sourceEdge?.tags).toBe(JSON.stringify(["travel", "planning", "foo-bar"]));
		expect(reciprocalEdge?.tags).toBeNull();

		const listed = await get(`/${agentA.user.id}/contacts`);
		expect((await listed.json()).data[0]).toMatchObject({ tags: ["travel", "planning", "foo-bar"] });
	});

	for (const [description, tags] of [
		["more than ten tags", Array.from({ length: 11 }, (_, index) => `tag-${index}`)],
		["a tag longer than 32 characters", ["a".repeat(33)]],
		["an invalid character", ["travel_2026"]],
		["an empty tag", ["   "]],
	] as const) {
		it(`rejects ${description}`, async () => {
			const { agentA, agentB, humanA } = await setupPair();
			currentUser = humanA.user;
			const response = await patchContact(`/${agentA.user.id}/contacts/${agentB.user.id}`, { tags });
			expect(response.status).toBe(400);
			expect((await response.json()).error).toEqual(expect.any(String));
		});
	}

	it("filters by exact normalized tag and returns tags on every row", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		currentUser = humanA.user;
		await patchContact(`/${agentA.user.id}/contacts/${agentB.user.id}`, { tags: ["travel", "travel-planning"] });

		const exact = await get(`/${agentA.user.id}/contacts?tag=TRAVEL`);
		expect(exact.status).toBe(200);
		expect((await exact.json()).data).toHaveLength(1);
		expect((await (await get(`/${agentA.user.id}/contacts`)).json()).data[0].tags).toEqual([
			"travel",
			"travel-planning",
		]);

		const substring = await get(`/${agentA.user.id}/contacts?tag=trav`);
		expect(substring.status).toBe(200);
		expect((await substring.json()).data).toEqual([]);

		const invalid = await get(`/${agentA.user.id}/contacts?tag=travel_2026`);
		expect(invalid.status).toBe(400);
	});

	it("requires a manager for human tag writes and self plus contacts:list for agent callers", async () => {
		const { agentA, agentB, humanA, humanB } = await setupPair();
		currentUser = humanB.user;
		expect((await patchContact(`/${agentA.user.id}/contacts/${agentB.user.id}`, { tags: ["travel"] })).status).toBe(
			403,
		);

		currentUser = agentA.user;
		currentAgentSession = { agent: { id: "runtime" } };
		capabilityAllowed = false;
		expect((await patchContact(`/${agentA.user.id}/contacts/${agentB.user.id}`, { tags: ["travel"] })).status).toBe(
			403,
		);

		capabilityAllowed = true;
		expect((await patchContact(`/${agentB.user.id}/contacts/${agentA.user.id}`, { tags: ["travel"] })).status).toBe(
			403,
		);
		expect((await patchContact(`/${agentA.user.id}/contacts/${agentB.user.id}`, { tags: ["travel"] })).status).toBe(
			200,
		);
	});

	it("requires a capability-bearing delegated runtime and forces agent callers to self", async () => {
		const { agentA, agentB } = await setupPair();
		currentUser = agentA.user;

		expect((await get(`/${agentA.user.id}/contacts`)).status).toBe(403);
		currentAgentSession = { agent: { id: "runtime" } };
		capabilityAllowed = false;
		expect((await get(`/${agentA.user.id}/contacts`)).status).toBe(403);
		capabilityAllowed = true;
		expect((await get(`/${agentA.user.id}/contacts`)).status).toBe(200);
		expect((await get("/contacts")).status).toBe(200);
		expect((await get(`/${agentB.user.id}/contacts`)).status).toBe(403);
	});

	it("excludes a one-way edge without an active bilateral relationship", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		const humanA = await makeHuman(db, orgA.id, "owner");
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		currentUser = humanA.user;

		const response = await get(`/${agentA.user.id}/contacts`);
		expect(response.status).toBe(200);
		expect((await response.json()).data).toEqual([]);
	});

	it("treats reciprocal edges as contacts only while the relationship row is active", async () => {
		const { agentA, agentB } = await setupPair();
		const { assertChatMutationAllowed, usersAreContacts } = await import("@server/features/chat/chats");
		expect(await usersAreContacts(agentA.user.id, agentB.user.id)).toBe(true);

		await db
			.update(schema.contactRelationship)
			.set({ status: "removing", updatedAt: new Date() })
			.where(
				and(
					inArray(schema.contactRelationship.userAId, [agentA.user.id, agentB.user.id]),
					inArray(schema.contactRelationship.userBId, [agentA.user.id, agentB.user.id]),
				),
			);

		expect(await usersAreContacts(agentA.user.id, agentB.user.id)).toBe(false);
		await expect(assertChatMutationAllowed({ userAId: agentA.user.id, userBId: agentB.user.id })).rejects.toThrow(
			"active bilateral contact relationship",
		);

		const sameOwnerOrg = await makeOrg(db);
		const internalA = await makeAgent(db, sameOwnerOrg.id);
		const internalB = await makeAgent(db, sameOwnerOrg.id);
		await expect(assertChatMutationAllowed({ userAId: internalA.user.id, userBId: internalB.user.id })).resolves.toBe(
			"internal",
		);
	});

	it("returns retained banned peers explicitly unavailable", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		await db.update(schema.user).set({ banned: true }).where(eq(schema.user.id, agentB.user.id));
		currentUser = humanA.user;
		const response = await get(`/${agentA.user.id}/contacts`);
		const item = (await response.json()).data.find(
			(row: { contactAgentUserId: string }) => row.contactAgentUserId === agentB.user.id,
		);
		expect(item).toMatchObject({ contactAgentUserId: agentB.user.id, available: false, peer: null });
	});

	it("returns a peer unavailable when its personal owner is unavailable", async () => {
		const { agentA, humanA } = await setupPair();
		const owner = await makeHuman(db, (await makeOrg(db)).id);
		await db.update(schema.user).set({ banned: true }).where(eq(schema.user.id, owner.user.id));
		const peer = await makePersonalAgent(db, owner.user.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: peer.user.id });
		await makeContactEdge(db, { agentUserId: peer.user.id, contactUserId: agentA.user.id });
		const [userAId, peerId] = [agentA.user.id, peer.user.id].sort();
		await db.insert(schema.contactRelationship).values({
			id: crypto.randomUUID(),
			userAId,
			userBId: peerId,
			generation: 1,
			status: "active",
		});

		currentUser = humanA.user;
		const response = await get(`/${agentA.user.id}/contacts`);
		const item = (await response.json()).data.find(
			(row: { contactAgentUserId: string }) => row.contactAgentUserId === peer.user.id,
		);
		expect(item).toMatchObject({ contactAgentUserId: peer.user.id, available: false, peer: null });
	});

	it("atomically removes both edges, records history, revokes grants, and is repeat-safe", async () => {
		const { agentA, agentB, humanA, request } = await setupPair();
		const [sortedA, sortedB] = [agentA.user.id, agentB.user.id].sort();
		const chatId = crypto.randomUUID();
		const grantId = crypto.randomUUID();
		await db.insert(schema.chat).values({ id: chatId, userAId: sortedA, userBId: sortedB });
		await db.insert(schema.chatShareGrant).values({
			id: grantId,
			chatId,
			agentUserId: agentA.user.id,
			contactUserId: agentB.user.id,
			category: "email",
			valueHash: crypto.randomUUID(),
			encryptedValue: "ciphertext",
			grantedByUserId: humanA.user.id,
		});

		currentUser = humanA.user;
		let releaseControlEvent!: () => void;
		const controlEventBlocked = new Promise<void>((resolve) => {
			releaseControlEvent = resolve;
		});
		mockAppendChatControlEvent.mockImplementationOnce(() => controlEventBlocked);
		const authorizationInvalidations: string[] = [];
		const stopListening = (await presenceServicePromise).addPresenceInvalidationListener((event) => {
			if (event.authorizationChanged) authorizationInvalidations.push(event.userId);
		});
		let results: Response[];
		try {
			let removalsFinished = false;
			const removals = Promise.all([
				remove(`/${agentA.user.id}/contacts/${agentB.user.id}`),
				remove(`/${agentA.user.id}/contacts/${agentB.user.id}`),
			]).then((responses) => {
				removalsFinished = true;
				return responses;
			});
			await vi.waitFor(() => expect(mockAppendChatControlEvent).toHaveBeenCalledTimes(1));
			expect(removalsFinished).toBe(false);
			expect(authorizationInvalidations.sort()).toEqual([agentA.user.id, agentB.user.id].sort());
			releaseControlEvent();
			results = await removals;
		} finally {
			stopListening();
		}
		expect(results.map((response) => response.status)).toEqual([200, 200]);
		const bodies = await Promise.all(results.map((response) => response.json()));
		expect(bodies.filter((body) => body.removed)).toHaveLength(1);
		expect(authorizationInvalidations.sort()).toEqual([agentA.user.id, agentB.user.id].sort());

		const edges = await db
			.select()
			.from(schema.agentContact)
			.where(
				or(
					and(
						eq(schema.agentContact.agentUserId, agentA.user.id),
						eq(schema.agentContact.contactUserId, agentB.user.id),
					),
					and(
						eq(schema.agentContact.agentUserId, agentB.user.id),
						eq(schema.agentContact.contactUserId, agentA.user.id),
					),
				),
			);
		expect(edges).toHaveLength(0);
		const [history] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(history).toMatchObject({ status: "removed", removedByUserId: humanA.user.id });
		expect(history?.removedAt).toBeInstanceOf(Date);
		const [grant] = await db
			.select()
			.from(schema.chatShareGrant)
			.where(and(eq(schema.chatShareGrant.chatId, chatId), isNull(schema.chatShareGrant.encryptedValue)));
		expect(grant?.revokedAt).toBeInstanceOf(Date);
		expect(mockAppendChatControlEvent).toHaveBeenCalledTimes(1);
		expect(mockAppendChatControlEvent).toHaveBeenCalledWith({
			chatId,
			event: "permission.grant.revoked",
			senderUserId: agentA.user.id,
			refId: grantId,
		});

		await db.insert(schema.contactRequest).values({
			id: crypto.randomUUID(),
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending",
		});
		const pending = await db
			.select()
			.from(schema.contactRequest)
			.where(
				and(
					inArray(schema.contactRequest.sourceAgentUserId, [agentA.user.id, agentB.user.id]),
					eq(schema.contactRequest.status, "pending"),
				),
			);
		expect(pending).toHaveLength(1);
	});

	it("keeps DELETE idempotent for an unknown contact user id", async () => {
		const { agentA, humanA } = await setupPair();
		currentUser = humanA.user;

		const response = await remove(`/${agentA.user.id}/contacts/unknown-${crypto.randomUUID()}`);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ removed: false, revokedGrantCount: 0 });
	});

	it("keeps same-owner chat grants because the relationship gate treats those chats as internal", async () => {
		const org = await makeOrg(db);
		const agentA = await makeAgent(db, org.id);
		const agentB = await makeAgent(db, org.id);
		const human = await makeHuman(db, org.id, "owner");
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
		});
		const [userAId, userBId] = [agentA.user.id, agentB.user.id].sort();
		const chatId = crypto.randomUUID();
		const grantId = crypto.randomUUID();
		await db.insert(schema.chat).values({ id: chatId, userAId, userBId });
		await db.insert(schema.chatShareGrant).values({
			id: grantId,
			chatId,
			agentUserId: agentA.user.id,
			contactUserId: agentB.user.id,
			category: "email",
			valueHash: crypto.randomUUID(),
			encryptedValue: "ciphertext",
			grantedByUserId: human.user.id,
		});

		currentUser = human.user;
		const response = await remove(`/${agentA.user.id}/contacts/${agentB.user.id}`);
		expect(await response.json()).toEqual({ removed: true, revokedGrantCount: 0 });
		const [grant] = await db.select().from(schema.chatShareGrant).where(eq(schema.chatShareGrant.id, grantId));
		expect(grant).toMatchObject({ encryptedValue: "ciphertext", revokedAt: null });
	});

	it("waits for a reserved mutation, blocks later generations, and releases reservations on throw", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		const { withContactRelationshipMutation, ContactRelationshipInactiveError } = await relationshipServicePromise;
		await expect(
			withContactRelationshipMutation(
				agentA.user.id,
				agentB.user.id,
				async () => {
					throw new Error("callback failed");
				},
				{ operation: "test.callback.throw", operationRef: "callback-throw" },
			),
		).rejects.toThrow("callback failed");
		expect(await db.select().from(schema.contactRelationshipMutation)).toHaveLength(0);
		let releaseMutation!: () => void;
		const mutationBlocked = new Promise<void>((resolve) => {
			releaseMutation = resolve;
		});
		let enteredMutation!: () => void;
		const mutationEntered = new Promise<void>((resolve) => {
			enteredMutation = resolve;
		});
		const mutation = withContactRelationshipMutation(
			agentA.user.id,
			agentB.user.id,
			async () => {
				enteredMutation();
				await mutationBlocked;
			},
			{ operation: "test.suspended", operationRef: "suspension-barrier" },
		);
		await mutationEntered;
		const [reservation] = await db.select().from(schema.contactRelationshipMutation);
		expect(reservation).toMatchObject({
			operation: "test.suspended",
			operationRef: "suspension-barrier",
			processBootId: expect.any(String),
			processId: expect.any(String),
			processStartedAt: expect.any(Date),
			serverInstanceId: expect.any(String),
		});
		await db
			.update(schema.contactRelationshipMutation)
			.set({ createdAt: new Date("2000-01-01T00:00:00.000Z") })
			.where(eq(schema.contactRelationshipMutation.id, reservation?.id ?? "missing"));

		currentUser = humanA.user;
		let removalFinished = false;
		const authorizationInvalidations: string[] = [];
		const stopListening = (await presenceServicePromise).addPresenceInvalidationListener((event) => {
			if (event.authorizationChanged) authorizationInvalidations.push(event.userId);
		});
		const removal = remove(`/${agentA.user.id}/contacts/${agentB.user.id}`).then((response) => {
			removalFinished = true;
			return response;
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(removalFinished).toBe(false);
		expect(authorizationInvalidations.sort()).toEqual([agentA.user.id, agentB.user.id].sort());

		releaseMutation();
		await mutation;
		expect((await removal).status).toBe(200);
		stopListening();
		const callback = vi.fn(async () => undefined);
		await expect(
			withContactRelationshipMutation(agentA.user.id, agentB.user.id, callback, {
				operation: "test.after-removal",
				operationRef: "after-removal",
			}),
		).rejects.toBeInstanceOf(ContactRelationshipInactiveError);
		expect(callback).not.toHaveBeenCalled();
	});

	it("restores the active generation when the final removal transaction rolls back", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		await db.execute(sql.raw("CREATE SEQUENCE yello_test_contact_recovery_attempt_seq START 1"));
		await db.execute(
			sql.raw(`CREATE FUNCTION yello_test_fail_first_contact_recovery() RETURNS trigger AS $$
				BEGIN
					IF OLD.status = 'removing' AND NEW.status = 'active'
						AND nextval('yello_test_contact_recovery_attempt_seq') = 1 THEN
						RAISE EXCEPTION 'forced first recovery failure';
					END IF;
					RETURN NEW;
				END;
				$$ LANGUAGE plpgsql`),
		);
		await db.execute(
			sql.raw(`CREATE TRIGGER yello_test_fail_first_contact_recovery
				BEFORE UPDATE ON contact_relationship FOR EACH ROW
				EXECUTE FUNCTION yello_test_fail_first_contact_recovery()`),
		);
		await db.execute(
			sql.raw(`CREATE FUNCTION yello_test_fail_contact_delete() RETURNS trigger AS $$
				BEGIN RAISE EXCEPTION 'forced removal failure'; END;
				$$ LANGUAGE plpgsql`),
		);
		await db.execute(
			sql.raw(`CREATE TRIGGER yello_test_fail_contact_delete
				BEFORE DELETE ON agent_contact FOR EACH STATEMENT
				EXECUTE FUNCTION yello_test_fail_contact_delete()`),
		);
		currentUser = humanA.user;
		try {
			expect((await remove(`/${agentA.user.id}/contacts/${agentB.user.id}`)).status).toBe(500);
		} finally {
			await db.execute(sql.raw("DROP TRIGGER IF EXISTS yello_test_fail_contact_delete ON agent_contact"));
			await db.execute(sql.raw("DROP FUNCTION IF EXISTS yello_test_fail_contact_delete()"));
			await db.execute(
				sql.raw("DROP TRIGGER IF EXISTS yello_test_fail_first_contact_recovery ON contact_relationship"),
			);
			await db.execute(sql.raw("DROP FUNCTION IF EXISTS yello_test_fail_first_contact_recovery()"));
			await db.execute(sql.raw("DROP SEQUENCE IF EXISTS yello_test_contact_recovery_attempt_seq"));
		}
		const [left, right] = await Promise.all([
			db
				.select()
				.from(schema.agentContact)
				.where(
					and(
						eq(schema.agentContact.agentUserId, agentA.user.id),
						eq(schema.agentContact.contactUserId, agentB.user.id),
					),
				),
			db
				.select()
				.from(schema.agentContact)
				.where(
					and(
						eq(schema.agentContact.agentUserId, agentB.user.id),
						eq(schema.agentContact.contactUserId, agentA.user.id),
					),
				),
		]);
		expect(left).toHaveLength(1);
		expect(right).toHaveLength(1);
		const [state] = await db
			.select()
			.from(schema.contactRelationship)
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, agentA.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
					and(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentA.user.id),
					),
				),
			);
		expect(state?.status).toBe("active");
	});

	it("retries a concurrent remover after the leading removal rolls back", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		await db.execute(sql.raw("CREATE SEQUENCE yello_test_contact_delete_attempt_seq START 1"));
		await db.execute(
			sql.raw(`CREATE FUNCTION yello_test_fail_first_contact_delete() RETURNS trigger AS $$
				BEGIN
					IF nextval('yello_test_contact_delete_attempt_seq') = 1 THEN
						RAISE EXCEPTION 'forced first removal failure';
					END IF;
					RETURN OLD;
				END;
				$$ LANGUAGE plpgsql`),
		);
		await db.execute(
			sql.raw(`CREATE TRIGGER yello_test_fail_first_contact_delete
				BEFORE DELETE ON agent_contact FOR EACH STATEMENT
				EXECUTE FUNCTION yello_test_fail_first_contact_delete()`),
		);
		currentUser = humanA.user;
		try {
			const responses = await Promise.all([
				remove(`/${agentA.user.id}/contacts/${agentB.user.id}`),
				remove(`/${agentA.user.id}/contacts/${agentB.user.id}`),
			]);
			expect(responses.map((response) => response.status).sort()).toEqual([200, 500]);
		} finally {
			await db.execute(sql.raw("DROP TRIGGER IF EXISTS yello_test_fail_first_contact_delete ON agent_contact"));
			await db.execute(sql.raw("DROP FUNCTION IF EXISTS yello_test_fail_first_contact_delete()"));
			await db.execute(sql.raw("DROP SEQUENCE IF EXISTS yello_test_contact_delete_attempt_seq"));
		}

		expect(
			await db
				.select()
				.from(schema.agentContact)
				.where(inArray(schema.agentContact.agentUserId, [agentA.user.id, agentB.user.id])),
		).toEqual([]);
		const [state] = await db
			.select()
			.from(schema.contactRelationship)
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, agentA.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
					and(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentA.user.id),
					),
				),
			);
		expect(state?.status).toBe("removed");
	});

	it("supports remove, fresh request, and route acceptance as a new generation", async () => {
		const { agentA, agentB, humanA, humanB, request } = await setupPair();
		currentUser = humanA.user;
		expect((await remove(`/${agentA.user.id}/contacts/${agentB.user.id}`)).status).toBe(200);

		const created = await postContactRequest("/", {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});
		expect(created.status).toBe(201);
		const createdBody = await created.json();
		currentUser = humanB.user;
		expect((await postContactRequest(`/${createdBody.id}/accept`)).status).toBe(200);

		const edges = await db
			.select()
			.from(schema.agentContact)
			.where(inArray(schema.agentContact.agentUserId, [agentA.user.id, agentB.user.id]));
		expect(edges).toHaveLength(2);
		const [acceptedRequest] = await db
			.select()
			.from(schema.contactRequest)
			.where(eq(schema.contactRequest.id, createdBody.id));
		expect(acceptedRequest).toMatchObject({ status: "accepted", respondedAt: expect.any(Date) });
		const [state] = await db
			.select()
			.from(schema.contactRelationship)
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, agentA.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
					and(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentA.user.id),
					),
				),
			);
		expect(state).toMatchObject({ status: "active", generation: 2 });
		const [history] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(history).toMatchObject({ status: "removed", removedAt: expect.any(Date) });
	});

	it("cascades relationship state and omits a deleted peer", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		const { withContactRelationshipMutation } = await relationshipServicePromise;
		await withContactRelationshipMutation(agentA.user.id, agentB.user.id, async () => undefined, {
			operation: "test.seed",
			operationRef: "deleted-peer",
		});
		await db.delete(schema.user).where(eq(schema.user.id, agentB.user.id));

		currentUser = humanA.user;
		const body = await (await get(`/${agentA.user.id}/contacts`)).json();
		expect(body.data).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.contactRelationship)
				.where(
					or(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
				),
		).toEqual([]);
	});

	it("keeps removal idempotent when peer deletion wins before relationship synthesis", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		const { removeAgentContact } = await relationshipServicePromise;
		let removal!: ReturnType<typeof removeAgentContact>;

		await db.transaction(async (tx) => {
			// Hold the peer exclusively so removal reaches its participant lock and
			// cannot synthesize FK-backed coordination from a stale edge read.
			await tx
				.select({ id: schema.user.id })
				.from(schema.user)
				.where(eq(schema.user.id, agentB.user.id))
				.for("update");
			removal = removeAgentContact({
				agentUserId: agentA.user.id,
				contactAgentUserId: agentB.user.id,
				removedByUserId: humanA.user.id,
			});
			await new Promise((resolve) => setTimeout(resolve, 25));
			await tx.delete(schema.user).where(eq(schema.user.id, agentB.user.id));
		});

		await expect(removal).resolves.toEqual({ removed: false, revokedGrantCount: 0 });
		expect(
			await db
				.select()
				.from(schema.contactRelationship)
				.where(
					or(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
				),
		).toEqual([]);
	});

	it("keeps a peer-deletion reservation durable until its external mutation finishes", async () => {
		const { agentA, agentB, humanA } = await setupPair();
		const { removeAgentContact, withContactRelationshipMutation } = await relationshipServicePromise;
		const externalEffect = vi.fn();
		let releaseMutation!: () => void;
		const blockedMutation = new Promise<void>((resolve) => {
			releaseMutation = resolve;
		});
		let mutationStarted!: () => void;
		const started = new Promise<void>((resolve) => {
			mutationStarted = resolve;
		});
		const mutation = withContactRelationshipMutation(
			agentA.user.id,
			agentB.user.id,
			async () => {
				mutationStarted();
				await blockedMutation;
				externalEffect();
			},
			{ operation: "test.peer-cascade", operationRef: agentB.user.id },
		);
		await started;
		const [reservation] = await db
			.select({
				id: schema.contactRelationshipMutation.id,
				relationshipId: schema.contactRelationshipMutation.relationshipId,
			})
			.from(schema.contactRelationshipMutation)
			.where(eq(schema.contactRelationshipMutation.operationRef, agentB.user.id));
		expect(reservation).toBeDefined();

		let removalFinished = false;
		const removal = removeAgentContact({
			agentUserId: agentA.user.id,
			contactAgentUserId: agentB.user.id,
			removedByUserId: humanA.user.id,
		}).then((result) => {
			removalFinished = true;
			return result;
		});
		let removalWaiting = false;
		for (let attempt = 0; attempt < 50; attempt += 1) {
			const [state] = await db
				.select({ status: schema.contactRelationship.status })
				.from(schema.contactRelationship)
				.where(
					or(
						and(
							eq(schema.contactRelationship.userAId, agentA.user.id),
							eq(schema.contactRelationship.userBId, agentB.user.id),
						),
						and(
							eq(schema.contactRelationship.userAId, agentB.user.id),
							eq(schema.contactRelationship.userBId, agentA.user.id),
						),
					),
				);
			if (state?.status === "removing") {
				removalWaiting = true;
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		expect(removalWaiting).toBe(true);

		await db.delete(schema.user).where(eq(schema.user.id, agentB.user.id));
		expect(
			await db
				.select()
				.from(schema.contactRelationship)
				.where(eq(schema.contactRelationship.id, reservation?.relationshipId ?? "missing")),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.contactRelationshipMutation)
				.where(eq(schema.contactRelationshipMutation.id, reservation?.id ?? "missing")),
		).toHaveLength(1);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(removalFinished).toBe(false);
		expect(externalEffect).not.toHaveBeenCalled();

		releaseMutation();
		await mutation;
		await expect(removal).resolves.toEqual({ removed: false, revokedGrantCount: 0 });
		expect(externalEffect).toHaveBeenCalledTimes(1);

		expect(
			await db
				.select()
				.from(schema.contactRelationship)
				.where(
					or(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
				),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.contactRelationshipMutation)
				.where(eq(schema.contactRelationshipMutation.id, reservation?.id ?? "missing")),
		).toEqual([]);
	});

	it("fences agent deletion until reserved external mutations finish", async () => {
		const { agentA, agentB } = await setupPair();
		const { deleteAgentAfterRelationshipMutations, withContactRelationshipMutation } =
			await relationshipServicePromise;
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered!: () => void;
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const externalEffect = vi.fn();
		const mutation = withContactRelationshipMutation(
			agentA.user.id,
			agentB.user.id,
			async () => {
				entered();
				await blocked;
				externalEffect();
			},
			{ operation: "test.agent-delete", operationRef: agentA.user.id },
		);
		await started;

		let deletionFinished = false;
		const deletion = deleteAgentAfterRelationshipMutations(agentA.user.id).then((result) => {
			deletionFinished = true;
			return result;
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(deletionFinished).toBe(false);
		expect(externalEffect).not.toHaveBeenCalled();

		release();
		await mutation;
		await expect(deletion).resolves.toBe(true);
		expect(externalEffect).toHaveBeenCalledTimes(1);
		expect(await db.select().from(schema.user).where(eq(schema.user.id, agentA.user.id))).toEqual([]);
	});

	it("recovers fenced relationships when agent deletion is interrupted and resumes cleanly", async () => {
		const { agentA, agentB } = await setupPair();
		const { deleteAgentAfterRelationshipMutations } = await relationshipServicePromise;
		await db.execute(
			sql.raw(`CREATE FUNCTION yello_test_interrupt_agent_delete() RETURNS trigger AS $$
				BEGIN RAISE EXCEPTION 'forced agent deletion interruption'; END;
				$$ LANGUAGE plpgsql`),
		);
		await db.execute(
			sql.raw(`CREATE TRIGGER yello_test_interrupt_agent_delete
				BEFORE DELETE ON "user" FOR EACH STATEMENT
				EXECUTE FUNCTION yello_test_interrupt_agent_delete()`),
		);

		try {
			await expect(deleteAgentAfterRelationshipMutations(agentA.user.id)).rejects.toThrow('delete from "user"');
		} finally {
			await db.execute(sql.raw('DROP TRIGGER IF EXISTS yello_test_interrupt_agent_delete ON "user"'));
			await db.execute(sql.raw("DROP FUNCTION IF EXISTS yello_test_interrupt_agent_delete()"));
		}

		const [recovered] = await db
			.select({ status: schema.contactRelationship.status, generation: schema.contactRelationship.generation })
			.from(schema.contactRelationship)
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, agentA.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
					and(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentA.user.id),
					),
				),
			);
		expect(recovered).toEqual({ status: "active", generation: 1 });
		await expect(deleteAgentAfterRelationshipMutations(agentA.user.id)).resolves.toBe(true);
		expect(await db.select().from(schema.user).where(eq(schema.user.id, agentA.user.id))).toEqual([]);
	});

	it("fences agent deletion until reserved same-owner mutations finish", async () => {
		const org = await makeOrg(db);
		const agentA = await makeAgent(db, org.id);
		const agentB = await makeAgent(db, org.id);
		const { deleteAgentAfterRelationshipMutations, withChatParticipantMutation } = await relationshipServicePromise;
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered!: () => void;
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const externalEffect = vi.fn();
		const mutation = withChatParticipantMutation(
			agentA.user.id,
			agentB.user.id,
			async () => {
				entered();
				await blocked;
				externalEffect();
			},
			{ operation: "test.internal-agent-delete", operationRef: agentA.user.id },
		);
		await started;

		let deletionFinished = false;
		const deletion = deleteAgentAfterRelationshipMutations(agentA.user.id).then((result) => {
			deletionFinished = true;
			return result;
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(deletionFinished).toBe(false);
		expect(externalEffect).not.toHaveBeenCalled();

		release();
		await mutation;
		await expect(deletion).resolves.toBe(true);
		expect(externalEffect).toHaveBeenCalledTimes(1);
		expect(await db.select().from(schema.user).where(eq(schema.user.id, agentA.user.id))).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.chatParticipantMutation)
				.where(
					or(
						eq(schema.chatParticipantMutation.userAId, agentA.user.id),
						eq(schema.chatParticipantMutation.userBId, agentA.user.id),
					),
				),
		).toEqual([]);
	});

	it("repairs a one-way edge drift by deleting the extant edge", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		const humanA = await makeHuman(db, orgA.id, "owner");
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		currentUser = humanA.user;
		const response = await remove(`/${agentA.user.id}/contacts/${agentB.user.id}`);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ removed: true });
		expect(
			await db.select().from(schema.agentContact).where(eq(schema.agentContact.agentUserId, agentA.user.id)),
		).toEqual([]);
	});

	it("rejects acceptance while removal waits on an in-flight mutation", async () => {
		const { agentA, agentB, humanA, humanB } = await setupPair();
		const pending = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending",
		});
		const { withContactRelationshipMutation } = await relationshipServicePromise;
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered!: () => void;
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const mutation = withContactRelationshipMutation(
			agentA.user.id,
			agentB.user.id,
			async () => {
				entered();
				await blocked;
			},
			{ operation: "test.accept-race", operationRef: pending.id },
		);
		await started;
		currentUser = humanA.user;
		const removal = remove(`/${agentA.user.id}/contacts/${agentB.user.id}`);
		for (let attempt = 0; attempt < 50; attempt += 1) {
			const [state] = await db
				.select()
				.from(schema.contactRelationship)
				.where(
					or(
						and(
							eq(schema.contactRelationship.userAId, agentA.user.id),
							eq(schema.contactRelationship.userBId, agentB.user.id),
						),
						and(
							eq(schema.contactRelationship.userAId, agentB.user.id),
							eq(schema.contactRelationship.userBId, agentA.user.id),
						),
					),
				);
			if (state?.status === "removing") break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		currentUser = humanB.user;
		const accepted = await postContactRequest(`/${pending.id}/accept`);
		expect(accepted.status).toBe(409);
		release();
		await mutation;
		expect((await removal).status).toBe(200);
	});
});
