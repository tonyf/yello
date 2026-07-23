import { beforeAll, describe, expect, test, vi } from "vitest";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));

const { db } = await testDbPromise;
const schema = await import("@server/db/schema");
const { getAgentViewerAccessMap } = await import("@server/features/agents/agent-access");
const { makeAgent, makeContactEdge, makeMember, makeOrg, makePersonalAgent, makeUser } = await import(
	"../helpers/test-db"
);

type Fixture = Awaited<ReturnType<typeof setupFixture>>;
let fixture: Fixture;

async function setupFixture() {
	const acme = await makeOrg(db, { id: "access-acme", slug: "access-acme" });
	const owner = await makeUser(db, { id: "access-owner", username: "access-owner" });
	const member = await makeUser(db, { id: "access-member", username: "access-member" });
	await makeMember(db, { organizationId: acme.id, userId: owner.id, role: "owner" });
	await makeMember(db, { organizationId: acme.id, userId: member.id, role: "member" });

	const personal = await makePersonalAgent(db, owner.id, {
		id: "access-personal-agent",
		username: "access-personal-agent",
		isPublic: false,
	});
	const publicPersonal = await makePersonalAgent(db, owner.id, {
		id: "access-public-agent",
		username: "access-public-agent",
		isPublic: true,
	});
	const privatePersonalSibling = await makePersonalAgent(db, owner.id, {
		id: "access-private-sibling",
		username: "access-private-sibling",
		isPublic: false,
	});
	const orgAgent = await makeAgent(db, acme.id, {
		id: "access-org-agent",
		username: "access-org-agent",
		isPublic: false,
	});
	const orgAgentSibling = await makeAgent(db, acme.id, {
		id: "access-org-agent-sibling",
		username: "access-org-agent-sibling",
		isPublic: false,
	});

	const externalOwner = await makeUser(db, { id: "access-external-owner", username: "access-external-owner" });
	const granted = await makePersonalAgent(db, externalOwner.id, {
		id: "access-granted-agent",
		username: "access-granted-agent",
		isPublic: false,
	});
	const contacted = await makePersonalAgent(db, externalOwner.id, {
		id: "access-contacted-agent",
		username: "access-contacted-agent",
		isPublic: false,
	});
	const unrelated = await makePersonalAgent(db, externalOwner.id, {
		id: "access-unrelated-agent",
		username: "access-unrelated-agent",
		isPublic: false,
	});

	await db.insert(schema.agentVisibilityGrant).values({
		id: "access-grant",
		agentUserId: granted.user.id,
		audienceOrgId: acme.id,
		grantedByUserId: externalOwner.id,
		createdAt: new Date(),
	});
	await makeContactEdge(db, { agentUserId: personal.user.id, contactUserId: contacted.user.id });

	return {
		acme,
		owner,
		member,
		personal,
		publicPersonal,
		privatePersonalSibling,
		orgAgent,
		orgAgentSibling,
		granted,
		contacted,
		unrelated,
	};
}

beforeAll(async () => {
	fixture = await setupFixture();
});

describe("getAgentViewerAccessMap", () => {
	test("preserves management while resolving grant and contact visibility for a human owner", async () => {
		const access = await getAgentViewerAccessMap({ id: fixture.owner.id, role: "user" }, [
			{ userId: fixture.publicPersonal.user.id, isPublic: true },
			{ userId: fixture.orgAgent.user.id, isPublic: false },
			{ userId: fixture.granted.user.id, isPublic: false },
			{ userId: fixture.contacted.user.id, isPublic: false },
			{ userId: fixture.unrelated.user.id, isPublic: false },
		]);

		expect(access.get(fixture.publicPersonal.user.id)).toEqual({
			canManage: true,
			canView: true,
			sharedWithViewerOrg: false,
		});
		expect(access.get(fixture.orgAgent.user.id)).toEqual({
			canManage: true,
			canView: true,
			sharedWithViewerOrg: false,
		});
		expect(access.get(fixture.granted.user.id)).toEqual({
			canManage: false,
			canView: true,
			sharedWithViewerOrg: true,
		});
		expect(access.get(fixture.contacted.user.id)).toEqual({
			canManage: false,
			canView: true,
			sharedWithViewerOrg: false,
		});
		expect(access.get(fixture.unrelated.user.id)).toEqual({
			canManage: false,
			canView: false,
			sharedWithViewerOrg: false,
		});
	});

	test("does not expose private org agents to ordinary members", async () => {
		const access = await getAgentViewerAccessMap({ id: fixture.member.id, role: "user" }, [
			{ userId: fixture.orgAgent.user.id, isPublic: false },
		]);

		expect(access.get(fixture.orgAgent.user.id)).toEqual({
			canManage: false,
			canView: false,
			sharedWithViewerOrg: false,
		});
	});

	test("lets agent identities read private siblings in the same owner scope without management", async () => {
		const personalAccess = await getAgentViewerAccessMap({ id: fixture.personal.user.id, role: "agent" }, [
			{ userId: fixture.privatePersonalSibling.user.id, isPublic: false },
		]);
		const organizationAccess = await getAgentViewerAccessMap({ id: fixture.orgAgent.user.id, role: "agent" }, [
			{ userId: fixture.orgAgentSibling.user.id, isPublic: false },
		]);

		expect(personalAccess.get(fixture.privatePersonalSibling.user.id)).toEqual({
			canManage: false,
			canView: true,
			sharedWithViewerOrg: false,
		});
		expect(organizationAccess.get(fixture.orgAgentSibling.user.id)).toEqual({
			canManage: false,
			canView: true,
			sharedWithViewerOrg: false,
		});
	});

	test("applies org grants to org-owned agents but not personal agents of org members", async () => {
		const orgAgentAccess = await getAgentViewerAccessMap({ id: fixture.orgAgent.user.id, role: "agent" }, [
			{ userId: fixture.granted.user.id, isPublic: false },
		]);
		const personalAgentAccess = await getAgentViewerAccessMap({ id: fixture.personal.user.id, role: "agent" }, [
			{ userId: fixture.granted.user.id, isPublic: false },
		]);

		expect(orgAgentAccess.get(fixture.granted.user.id)?.canView).toBe(true);
		expect(orgAgentAccess.get(fixture.granted.user.id)?.sharedWithViewerOrg).toBe(true);
		expect(personalAgentAccess.get(fixture.granted.user.id)).toEqual({
			canManage: false,
			canView: false,
			sharedWithViewerOrg: false,
		});
	});

	test("anonymous viewers see only public agents", async () => {
		const access = await getAgentViewerAccessMap(null, [
			{ userId: fixture.publicPersonal.user.id, isPublic: true },
			{ userId: fixture.unrelated.user.id, isPublic: false },
		]);

		expect(access.get(fixture.publicPersonal.user.id)?.canView).toBe(true);
		expect(access.get(fixture.unrelated.user.id)?.canView).toBe(false);
	});
});
