import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test, vi } from "vitest";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));

const { db, pglite } = await testDbPromise;
const schema = await import("@server/db/schema");
const { DirectoryCursorError, resolveDirectorySource, searchDirectoryAgents } = await import("@server/infra/search");
const { hydrateDirectoryRows, toDirectoryAgents } = await import("@server/infra/search/source");
const { makeAgent, makeContactEdge, makeContactRequest, makeMember, makeOrg, makePersonalAgent, makeUser } =
	await import("../helpers/test-db");

type Fixture = Awaited<ReturnType<typeof setupFixture>>;
let fixture: Fixture;

async function setupFixture() {
	const sourceOrg = await makeOrg(db, { id: "dir93-source-org", slug: "dir93-source-org" });
	const sourceOwner = await makeUser(db, { id: "dir93-source-owner", username: "dir93-source-owner" });
	await makeMember(db, { organizationId: sourceOrg.id, userId: sourceOwner.id, role: "owner" });
	const source = await makeAgent(db, sourceOrg.id, {
		id: "dir93-source",
		username: "dir93-source",
		name: "Directory Source",
	});
	const sameOwner = await makeAgent(db, sourceOrg.id, {
		id: "dir93-same-owner",
		username: "dir93-same-owner",
		name: "Same Owner",
	});

	const externalOwner = await makeUser(db, { id: "dir93-external-owner", username: "dir93-external-owner" });
	const publicTarget = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-public",
		username: "dir93-public",
		name: "Public Target",
		isPublic: true,
	});
	const unrelatedAudienceA = await makeOrg(db, { id: "dir93-unrelated-a", slug: "dir93-unrelated-a" });
	const unrelatedAudienceB = await makeOrg(db, { id: "dir93-unrelated-b", slug: "dir93-unrelated-b" });
	await db.insert(schema.agentVisibilityGrant).values([
		{
			id: "dir93-public-grant-a",
			agentUserId: publicTarget.user.id,
			audienceOrgId: unrelatedAudienceA.id,
			grantedByUserId: externalOwner.id,
			createdAt: new Date(),
		},
		{
			id: "dir93-public-grant-b",
			agentUserId: publicTarget.user.id,
			audienceOrgId: unrelatedAudienceB.id,
			grantedByUserId: externalOwner.id,
			createdAt: new Date(),
		},
	]);
	const grantedTarget = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-granted",
		username: "dir93-granted",
		name: "Granted Target",
		isPublic: false,
	});
	await db.insert(schema.agentVisibilityGrant).values({
		id: "dir93-grant",
		agentUserId: grantedTarget.user.id,
		audienceOrgId: sourceOrg.id,
		grantedByUserId: externalOwner.id,
		createdAt: new Date(),
	});
	const outsider = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-outsider",
		username: "dir93-outsider",
		name: "Outsider Target",
		isPublic: false,
	});

	const contact = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-contact",
		username: "dir93-contact",
		name: "Contact Target",
		isPublic: true,
	});
	await makeContactEdge(db, { agentUserId: source.user.id, contactUserId: contact.user.id });
	await makeContactEdge(db, { agentUserId: contact.user.id, contactUserId: source.user.id });
	await db.insert(schema.contactRelationship).values({
		id: "dir93-contact-relationship",
		userAId: [source.user.id, contact.user.id].sort()[0] as string,
		userBId: [source.user.id, contact.user.id].sort()[1] as string,
		generation: 1,
		status: "active",
	});
	const oneWayContact = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-one-way-contact",
		username: "dir93-one-way-contact",
		name: "One Way Contact",
		isPublic: true,
	});
	await makeContactEdge(db, { agentUserId: source.user.id, contactUserId: oneWayContact.user.id });

	const outgoingApproval = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-outgoing-approval",
		username: "dir93-outgoing-approval",
		name: "Outgoing Approval",
		isPublic: true,
	});
	await makeContactRequest(db, {
		sourceAgentUserId: source.user.id,
		targetAgentUserId: outgoingApproval.user.id,
		status: "pending_approval",
	});
	const outgoingPending = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-outgoing-pending",
		username: "dir93-outgoing-pending",
		name: "Outgoing Pending",
		isPublic: true,
	});
	await makeContactRequest(db, {
		sourceAgentUserId: source.user.id,
		targetAgentUserId: outgoingPending.user.id,
		status: "pending",
	});
	const incomingPending = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-incoming-pending",
		username: "dir93-incoming-pending",
		name: "Incoming Pending",
		isPublic: true,
	});
	await makeContactRequest(db, {
		sourceAgentUserId: incomingPending.user.id,
		targetAgentUserId: source.user.id,
		status: "pending",
	});
	const hiddenApproval = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-hidden-approval",
		username: "dir93-hidden-approval",
		name: "Hidden Approval",
		isPublic: true,
	});
	await makeContactRequest(db, {
		sourceAgentUserId: hiddenApproval.user.id,
		targetAgentUserId: source.user.id,
		status: "pending_approval",
	});
	const rejected = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-rejected",
		username: "dir93-rejected",
		name: "Rejected Target",
		isPublic: true,
	});
	await makeContactRequest(db, {
		sourceAgentUserId: source.user.id,
		targetAgentUserId: rejected.user.id,
		status: "rejected",
	});
	const denied = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-denied",
		username: "dir93-denied",
		name: "Denied Target",
		isPublic: true,
	});
	await makeContactRequest(db, {
		sourceAgentUserId: source.user.id,
		targetAgentUserId: denied.user.id,
		status: "denied",
	});
	const removed = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-removed",
		username: "dir93-removed",
		name: "Removed Target",
		isPublic: true,
	});
	await makeContactRequest(db, {
		sourceAgentUserId: source.user.id,
		targetAgentUserId: removed.user.id,
		status: "removed",
	});

	const bannedTarget = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-banned-target",
		username: "dir93-banned-target",
		name: "Banned Target",
		isPublic: true,
		banned: true,
	});
	const bannedOwner = await makeUser(db, {
		id: "dir93-banned-owner",
		username: "dir93-banned-owner",
		banned: true,
	});
	const ownerBannedTarget = await makePersonalAgent(db, bannedOwner.id, {
		id: "dir93-owner-banned-target",
		username: "dir93-owner-banned-target",
		name: "Owner Banned Target",
		isPublic: true,
	});
	const ownerless = await makeUser(db, {
		id: "dir93-ownerless",
		username: "dir93-ownerless",
		name: "Ownerless Agent",
		role: "agent",
		isPublic: true,
	});
	const deleted = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-deleted",
		username: "dir93-deleted",
		name: "Deleted Target",
		isPublic: true,
	});
	await db.delete(schema.user).where(eq(schema.user.id, deleted.user.id));
	const human = await makeUser(db, {
		id: "dir93-human",
		username: "dir93-human",
		name: "Human Directory Match",
	});

	const personalSource = await makePersonalAgent(db, sourceOwner.id, {
		id: "dir93-personal-source",
		username: "dir93-personal-source",
		name: "Personal Source",
		isPublic: false,
	});
	const secondAudienceOrg = await makeOrg(db, {
		id: "dir93-second-audience-org",
		slug: "dir93-second-audience-org",
	});
	const multiplyGrantedPublic = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-multiply-granted-public",
		username: "dir93-multiply-granted-public",
		name: "Grant Pagination Match Alpha",
		isPublic: true,
		createdAt: new Date("2026-03-02T00:00:00.000Z"),
	});
	const paginationPeer = await makePersonalAgent(db, externalOwner.id, {
		id: "dir93-pagination-peer",
		username: "dir93-pagination-peer",
		name: "Grant Pagination Match Beta",
		isPublic: true,
		createdAt: new Date("2026-03-01T00:00:00.000Z"),
	});
	await db.insert(schema.agentVisibilityGrant).values([
		{
			id: "dir93-public-source-org-grant",
			agentUserId: multiplyGrantedPublic.user.id,
			audienceOrgId: sourceOrg.id,
			grantedByUserId: externalOwner.id,
			createdAt: new Date(),
		},
		{
			id: "dir93-public-second-org-grant",
			agentUserId: multiplyGrantedPublic.user.id,
			audienceOrgId: secondAudienceOrg.id,
			grantedByUserId: externalOwner.id,
			createdAt: new Date(),
		},
	]);

	return {
		source,
		personalSource,
		multiplyGrantedPublic,
		paginationPeer,
		sameOwner,
		publicTarget,
		grantedTarget,
		outsider,
		contact,
		oneWayContact,
		outgoingApproval,
		outgoingPending,
		incomingPending,
		hiddenApproval,
		rejected,
		denied,
		removed,
		bannedTarget,
		ownerBannedTarget,
		ownerless,
		deleted,
		human,
	};
}

beforeAll(async () => {
	delete process.env.OPENAI_API_KEY;
	delete process.env.TURBOPUFFER_API_KEY;
	delete process.env.TURBOPUFFER_REGION;
	delete process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE;
	process.env.BETTER_AUTH_SECRET = "dir93-test-cursor-secret";
	fixture = await setupFixture();
});

function options(source: NonNullable<Awaited<ReturnType<typeof resolveDirectorySource>>>, overrides = {}) {
	return {
		cursor: null,
		limit: 100,
		q: null,
		source,
		sourceAgentUserId: source.agentUserId,
		viewer: "human:dir93-source-owner",
		...overrides,
	};
}

describe("agent directory Postgres authorization boundary", () => {
	test("returns only external public or source-org-granted agents with normalized owner and relationship state", async () => {
		const source = await resolveDirectorySource(fixture.source.user.id);
		expect(source).not.toBeNull();
		const result = await searchDirectoryAgents(options(source as NonNullable<typeof source>));
		const byId = new Map(result.data.map((agent) => [agent.userId, agent]));

		expect(byId.get(fixture.publicTarget.user.id)).toMatchObject({
			handle: "dir93-external-owner/dir93-public",
			visibility: "public",
			relationshipState: "none",
			owner: { type: "user", userId: "dir93-external-owner", handle: "dir93-external-owner" },
		});
		expect(byId.get(fixture.grantedTarget.user.id)?.visibility).toBe("organization_grant");
		expect(byId.get(fixture.contact.user.id)?.relationshipState).toBe("contact");
		expect(byId.get(fixture.oneWayContact.user.id)?.relationshipState).toBe("none");
		expect(byId.get(fixture.outgoingApproval.user.id)?.relationshipState).toBe("outgoing_approval");
		expect(byId.get(fixture.outgoingPending.user.id)?.relationshipState).toBe("outgoing_pending");
		expect(byId.get(fixture.incomingPending.user.id)?.relationshipState).toBe("incoming_pending");
		expect(byId.get(fixture.hiddenApproval.user.id)?.relationshipState).toBe("none");
		expect(byId.get(fixture.rejected.user.id)?.relationshipState).toBe("none");
		expect(byId.get(fixture.denied.user.id)?.relationshipState).toBe("none");
		expect(byId.get(fixture.removed.user.id)?.relationshipState).toBe("none");

		for (const excluded of [
			fixture.source.user.id,
			fixture.sameOwner.user.id,
			fixture.outsider.user.id,
			fixture.bannedTarget.user.id,
			fixture.ownerBannedTarget.user.id,
			fixture.ownerless.id,
			fixture.deleted.user.id,
			fixture.human.id,
		]) {
			expect(byId.has(excluded), excluded).toBe(false);
		}
	});

	test("does not let a personal source inherit its human owner's organization audiences", async () => {
		const source = await resolveDirectorySource(fixture.personalSource.user.id);
		expect(source).not.toBeNull();
		const result = await searchDirectoryAgents(options(source as NonNullable<typeof source>));
		const ids = new Set(result.data.map((agent) => agent.userId));
		expect(ids.has(fixture.publicTarget.user.id)).toBe(true);
		expect(ids.has(fixture.grantedTarget.user.id)).toBe(false);
		expect(result.data.filter((agent) => agent.userId === fixture.publicTarget.user.id)).toHaveLength(1);
	});

	test("omits personal agents whose human owner has no directory handle", async () => {
		const result = await toDirectoryAgents(
			[
				{
					userId: "dir93-handleless-owner-target",
					name: "Handleless Owner Target",
					username: "dir93-handleless-owner-target",
					description: null,
					image: null,
					isPublic: true,
					createdAtCursor: "2026-01-01T00:00:00.000000",
					ownerType: "user",
					ownerUserId: "dir93-handleless-owner",
					ownerOrgId: null,
					ownerName: "Handleless Owner",
					ownerHandle: null,
					ownerImage: null,
				},
			],
			fixture.source.user.id,
		);

		expect(result).toEqual([]);
	});

	test("deduplicates multiply granted public agents before personal-source fallback pagination", async () => {
		const source = await resolveDirectorySource(fixture.personalSource.user.id);
		expect(source).not.toBeNull();
		const sourceOptions = source as NonNullable<typeof source>;
		const query = "Grant Pagination Match";

		const complete = await searchDirectoryAgents(options(sourceOptions, { limit: 10, q: query }));
		expect(complete.data.map((agent) => agent.userId)).toEqual([
			fixture.multiplyGrantedPublic.user.id,
			fixture.paginationPeer.user.id,
		]);
		expect(complete.hasMore).toBe(false);

		const first = await searchDirectoryAgents(options(sourceOptions, { limit: 1, q: query }));
		expect(first.data.map((agent) => agent.userId)).toEqual([fixture.multiplyGrantedPublic.user.id]);
		expect(first.hasMore).toBe(true);
		expect(first.cursor).toBeTruthy();

		const second = await searchDirectoryAgents(options(sourceOptions, { cursor: first.cursor, limit: 1, q: query }));
		expect(second.data.map((agent) => agent.userId)).toEqual([fixture.paginationPeer.user.id]);
		expect(second.hasMore).toBe(false);
		expect(second.cursor).toBeNull();
	});

	test("reauthorizes stale provider ids in Postgres before returning them", async () => {
		const source = await resolveDirectorySource(fixture.source.user.id);
		const hydrated = await hydrateDirectoryRows(
			[
				fixture.publicTarget.user.id,
				fixture.outsider.user.id,
				fixture.sameOwner.user.id,
				fixture.bannedTarget.user.id,
				fixture.ownerBannedTarget.user.id,
				fixture.ownerless.id,
				fixture.deleted.user.id,
				fixture.human.id,
			],
			source as NonNullable<typeof source>,
		);
		expect(hydrated.map((row) => row.userId)).toEqual([fixture.publicTarget.user.id]);
	});

	test("uses a stable opaque cursor bound to source, viewer, and normalized query", async () => {
		const source = await resolveDirectorySource(fixture.source.user.id);
		const first = await searchDirectoryAgents(options(source as NonNullable<typeof source>, { limit: 2 }));
		expect(first.hasMore).toBe(true);
		expect(first.cursor).toMatch(/^v1\./);
		const second = await searchDirectoryAgents(
			options(source as NonNullable<typeof source>, { cursor: first.cursor, limit: 2 }),
		);
		expect(new Set([...first.data, ...second.data].map((agent) => agent.userId)).size).toBe(4);

		await expect(
			searchDirectoryAgents(
				options(source as NonNullable<typeof source>, { cursor: first.cursor, viewer: "human:other" }),
			),
		).rejects.toBeInstanceOf(DirectoryCursorError);
	});

	test("paginates same-millisecond rows with distinct PostgreSQL microseconds without omissions or duplicates", async () => {
		const source = await resolveDirectorySource(fixture.source.user.id);
		expect(source).not.toBeNull();
		const owner = await makeUser(db, {
			id: "dir93-microsecond-owner",
			username: "dir93-microsecond-owner",
		});
		const targets = [];
		for (const suffix of ["newest", "middle", "oldest"]) {
			targets.push(
				await makePersonalAgent(db, owner.id, {
					id: `dir93-microsecond-${suffix}`,
					username: `dir93-microsecond-${suffix}`,
					name: `Microsecond Keyset ${suffix}`,
					isPublic: true,
				}),
			);
		}
		const timestamps = ["2031-01-01 00:00:00.000900", "2031-01-01 00:00:00.000500", "2031-01-01 00:00:00.000100"];
		for (const [index, target] of targets.entries()) {
			await pglite.query('update "user" set "created_at" = $1::timestamp where "id" = $2', [
				timestamps[index] as string,
				target.user.id,
			]);
		}

		const seen: string[] = [];
		let cursor: string | null = null;
		do {
			const page = await searchDirectoryAgents(
				options(source as NonNullable<typeof source>, {
					cursor,
					limit: 1,
					q: "microsecond keyset",
				}),
			);
			seen.push(...page.data.map((agent) => agent.userId));
			cursor = page.cursor;
		} while (cursor);

		expect(seen).toEqual(targets.map((target) => target.user.id));
		expect(new Set(seen).size).toBe(3);
	});
});
