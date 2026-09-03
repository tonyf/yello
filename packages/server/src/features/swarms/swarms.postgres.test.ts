import { generateKeypair } from "@auth/agent";
import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Keep the integration test on the real Agent Auth plugin. Username validation
// is unrelated and cannot be initialized in Vitest's Bun worker.
vi.mock("@server/protocol/username", () => ({
	composeAgentHandle: (owner: { id: string; username: string | null } | null, username: string, userId = "") =>
		`${owner?.username ?? owner?.id ?? userId}/${username}`,
	usernamePluginOptions: {},
}));

const testDatabaseUrl = process.env.SWARM_TEST_DATABASE_URL;
const enabled = Boolean(testDatabaseUrl?.match(/\/yello_swarm_test(?:\?|$)/));
if (process.env.SWARM_REQUIRE_DATABASE === "1" && !enabled) {
	throw new Error("SWARM_TEST_DATABASE_URL must target a dedicated database named yello_swarm_test");
}

describe.skipIf(!enabled)("swarm PostgreSQL invariants", () => {
	let db: typeof import("@server/db")["db"];
	let dbPool: typeof import("@server/db")["dbPool"];
	let schema: typeof import("@server/db/schema");
	let findSwarm: typeof import("./swarms")["findSwarm"];
	let enrollSwarmMember: typeof import("./swarms")["enrollSwarmMember"];
	let findLiveOwnedAgentForEnrollment: typeof import("./swarms")["findLiveOwnedAgentForEnrollment"];
	let liveAgentProfileFilter: typeof import("@server/features/agents/agent-profile-lifecycle")["liveAgentProfileFilter"];
	let retireProfiles: typeof import("@server/features/agents/agent-profile-lifecycle")["retireProfiles"];
	let listAccessibleChats: typeof import("@server/features/chat/list-chats")["listAccessibleChats"];

	const baseUrl = "http://swarm-postgres.test";
	const userId = "20000000-0000-4000-8000-000000000001";

	beforeAll(async () => {
		if (!testDatabaseUrl) return;
		process.env.DATABASE_URL = testDatabaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = "swarm-postgres-test-secret";
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("@server/db"));
		schema = await import("@server/db/schema");
		({ findSwarm, enrollSwarmMember, findLiveOwnedAgentForEnrollment } = await import("./swarms"));
		({ liveAgentProfileFilter, retireProfiles } = await import("@server/features/agents/agent-profile-lifecycle"));
		({ listAccessibleChats } = await import("@server/features/chat/list-chats"));
	}, 30_000);

	async function clean() {
		await db.delete(schema.chat);
		await db.delete(schema.swarmMember);
		await db.delete(schema.swarm);
		await db.delete(schema.agentProfile);
		await db.delete(schema.agentCapabilityGrant);
		await db.delete(schema.agentAuth);
		await db.delete(schema.agentHost);
		await db.delete(schema.user);
	}

	beforeEach(async () => {
		await clean();
		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "Swarm test owner",
			username: "swarm-test-owner",
			email: "swarm-postgres-test@yello.test",
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});
	}, 30_000);

	afterAll(async () => {
		if (!enabled || !db) return;
		await clean();
		await dbPool.close();
	}, 30_000);

	async function createProfile(username: string, id: string = crypto.randomUUID()) {
		const now = new Date();
		const [profile] = await db
			.insert(schema.agentProfile)
			.values({
				id,
				name: username,
				username,
				kind: "persistent",
				visibility: "private",
				userId,
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		if (!profile) throw new Error("Unable to create profile fixture");
		return profile;
	}

	async function createSwarm(name: string) {
		const [swarm] = await db.insert(schema.swarm).values({ ownerUserId: userId, name }).returning();
		if (!swarm) throw new Error("Unable to create swarm fixture");
		return swarm;
	}

	async function enrollLocked(swarmId: string, agentProfileId: string) {
		return db.transaction(async (tx) => {
			const swarm = await findSwarm(tx, swarmId, true);
			if (!swarm) throw new Error("Swarm fixture disappeared");
			return enrollSwarmMember(tx, swarm, swarm.members, {
				agentProfileId,
			});
		});
	}

	it("serializes concurrent additions at the member limit", async () => {
		const swarm = await createSwarm("capacity-race");
		const profiles = await Promise.all(
			Array.from({ length: 33 }, (_, index) => createProfile(`worker-${index.toString().padStart(2, "0")}`)),
		);
		await db.insert(schema.swarmMember).values(
			profiles.slice(0, 31).map((profile) => ({
				swarmId: swarm.id,
				agentProfileId: profile.id,
			})),
		);
		const candidateA = profiles[31];
		const candidateB = profiles[32];
		if (!candidateA || !candidateB) throw new Error("Unable to create capacity candidates");

		const results = await Promise.allSettled([
			enrollLocked(swarm.id, candidateA.id),
			enrollLocked(swarm.id, candidateB.id),
		]);

		expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
		expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
		const [stored] = await db
			.select({ value: count() })
			.from(schema.swarmMember)
			.where(eq(schema.swarmMember.swarmId, swarm.id));
		expect(Number(stored?.value)).toBe(32);
	}, 30_000);

	it("does not let enrollment commit after a concurrent end", async () => {
		const swarm = await createSwarm("end-race");
		const candidate = await createProfile("candidate");
		let releaseEnd: (() => void) | undefined;
		const endMayCommit = new Promise<void>((resolve) => {
			releaseEnd = resolve;
		});
		let endHasLock: (() => void) | undefined;
		const endLocked = new Promise<void>((resolve) => {
			endHasLock = resolve;
		});

		const ending = db.transaction(async (tx) => {
			await findSwarm(tx, swarm.id, true);
			endHasLock?.();
			await endMayCommit;
			await tx
				.update(schema.swarm)
				.set({ status: "ended", endedAt: new Date() })
				.where(eq(schema.swarm.id, swarm.id));
		});
		await endLocked;
		const enrolling = enrollLocked(swarm.id, candidate.id);
		releaseEnd?.();

		await ending;
		await expect(enrolling).rejects.toThrow();
		const membership = await db.query.swarmMember.findFirst({
			where: { swarmId: { eq: swarm.id }, agentProfileId: { eq: candidate.id } },
		});
		expect(membership).toBeUndefined();
	}, 30_000);

	it("allows a profile in several swarms but only once in each swarm", async () => {
		const [swarmA, swarmB, profile] = await Promise.all([
			createSwarm("constraints-a"),
			createSwarm("constraints-b"),
			createProfile("profile-a"),
		]);
		await db.insert(schema.swarmMember).values({
			swarmId: swarmA.id,
			agentProfileId: profile.id,
		});

		await expect(
			db.insert(schema.swarmMember).values({
				swarmId: swarmA.id,
				agentProfileId: profile.id,
			}),
		).rejects.toMatchObject({ cause: { errno: "23505" } });
		await expect(
			db.insert(schema.swarmMember).values({ swarmId: swarmB.id, agentProfileId: profile.id }),
		).resolves.toBeDefined();
	}, 30_000);

	it("returns only persistent and active unexpired ephemeral profiles as live", async () => {
		const now = new Date("2026-09-02T12:00:00.000Z");
		const hostId = "swarm-live-profile-host";
		const keypair = await generateKeypair();
		const runtimeIds = {
			active: "20000000-0000-4000-8000-000000000011",
			revoked: "20000000-0000-4000-8000-000000000012",
			expired: "20000000-0000-4000-8000-000000000013",
		};
		await createProfile("persistent-profile");
		await db.insert(schema.agentHost).values({
			id: hostId,
			name: "Live profile test host",
			userId,
			status: "active",
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentAuth).values([
			{
				id: runtimeIds.active,
				name: "Active runtime",
				userId,
				hostId,
				status: "active",
				mode: "delegated",
				publicKey: JSON.stringify(keypair.publicKey),
				kid: keypair.publicKey.kid,
				expiresAt: new Date("2026-09-02T13:00:00.000Z"),
				createdAt: now,
				updatedAt: now,
			},
			{
				id: runtimeIds.revoked,
				name: "Revoked runtime",
				userId,
				hostId,
				status: "revoked",
				mode: "delegated",
				publicKey: JSON.stringify(keypair.publicKey),
				kid: keypair.publicKey.kid,
				createdAt: now,
				updatedAt: now,
			},
			{
				id: runtimeIds.expired,
				name: "Expired runtime",
				userId,
				hostId,
				status: "active",
				mode: "delegated",
				publicKey: JSON.stringify(keypair.publicKey),
				kid: keypair.publicKey.kid,
				expiresAt: new Date("2026-09-02T11:00:00.000Z"),
				createdAt: now,
				updatedAt: now,
			},
		]);
		await db.insert(schema.agentProfile).values(
			Object.entries(runtimeIds).map(([state, agentAuthId]) => ({
				name: `${state} profile`,
				username: `${state}-profile`,
				kind: "ephemeral" as const,
				visibility: "private" as const,
				userId,
				agentAuthId,
				createdAt: now,
				updatedAt: now,
			})),
		);

		const profiles = await db.query.agentProfile.findMany({
			where: { userId: { eq: userId }, ...liveAgentProfileFilter(now) },
			columns: { username: true },
			orderBy: { username: "asc" },
		});

		expect(profiles.map(({ username }) => username)).toEqual(["active-profile", "persistent-profile"]);
	}, 30_000);

	it("retires a membership when its ephemeral runtime is revoked during enrollment", async () => {
		const now = new Date();
		const runtimeId = "20000000-0000-4000-8000-000000000014";
		const hostId = "swarm-enrollment-race-host";
		const keypair = await generateKeypair();
		await db.insert(schema.agentHost).values({
			id: hostId,
			name: "Enrollment race host",
			userId,
			status: "active",
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentAuth).values({
			id: runtimeId,
			name: "Enrollment race runtime",
			userId,
			hostId,
			status: "active",
			mode: "delegated",
			publicKey: JSON.stringify(keypair.publicKey),
			kid: keypair.publicKey.kid,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentProfile).values({
			name: "Enrollment race agent",
			username: "enrollment-race-agent",
			kind: "ephemeral",
			visibility: "private",
			userId,
			agentAuthId: runtimeId,
			createdAt: now,
			updatedAt: now,
		});
		const swarm = await createSwarm("enrollment-retirement-race");
		let releaseEnrollment: (() => void) | undefined;
		const enrollmentMayCommit = new Promise<void>((resolve) => {
			releaseEnrollment = resolve;
		});
		let runtimeHasLock: (() => void) | undefined;
		const runtimeLocked = new Promise<void>((resolve) => {
			runtimeHasLock = resolve;
		});

		const enrollment = db.transaction(async (tx) => {
			const loaded = await findSwarm(tx, swarm.id, true);
			if (!loaded) throw new Error("Swarm fixture disappeared");
			const agent = await findLiveOwnedAgentForEnrollment(tx, userId, "enrollment-race-agent");
			if (!agent) throw new Error("Live profile fixture disappeared");
			runtimeHasLock?.();
			await enrollmentMayCommit;
			return enrollSwarmMember(tx, loaded, loaded.members, { agentProfileId: agent.id });
		});
		await runtimeLocked;
		const retirement = (async () => {
			await db
				.update(schema.agentAuth)
				.set({ status: "revoked", updatedAt: new Date() })
				.where(eq(schema.agentAuth.id, runtimeId));
			await retireProfiles([runtimeId], true);
		})();
		await Bun.sleep(25);
		releaseEnrollment?.();
		await Promise.all([enrollment, retirement]);

		const membership = await db.query.swarmMember.findFirst({
			where: { swarmId: { eq: swarm.id } },
		});
		expect(membership?.status).toBe("removed");
	}, 30_000);

	it("scopes chats by historical membership and allows the same pair in multiple swarms", async () => {
		const profileIds = {
			a: "20000000-0000-4000-8000-000000000021",
			b: "20000000-0000-4000-8000-000000000022",
			unrelated: "20000000-0000-4000-8000-000000000023",
		};
		const [agentA, agentB, unrelated] = await Promise.all([
			createProfile("chat-agent-a", profileIds.a),
			createProfile("chat-agent-b", profileIds.b),
			createProfile("chat-unrelated", profileIds.unrelated),
		]);
		const [sharedChat] = await db
			.insert(schema.chat)
			.values({ agentAId: agentA.id, agentBId: agentB.id })
			.returning();
		await db.insert(schema.chat).values({ agentAId: agentA.id, agentBId: unrelated.id });
		const [historicalSwarm, secondSwarm] = await Promise.all([
			createSwarm("historical-chat-scope"),
			createSwarm("second-chat-scope"),
		]);
		await db.insert(schema.swarmMember).values([
			{
				swarmId: historicalSwarm.id,
				agentProfileId: agentA.id,
			},
			{
				swarmId: historicalSwarm.id,
				agentProfileId: agentB.id,
				status: "removed",
				removedAt: new Date(),
			},
			{
				swarmId: secondSwarm.id,
				agentProfileId: agentA.id,
			},
			{
				swarmId: secondSwarm.id,
				agentProfileId: agentB.id,
			},
		]);
		if (!sharedChat) throw new Error("Unable to create shared chat fixture");

		const options = { userId, page: 1, pageSize: 20 };
		const [historicalChats, secondSwarmChats] = await Promise.all([
			listAccessibleChats({ ...options, swarmId: historicalSwarm.id }),
			listAccessibleChats({ ...options, swarmId: secondSwarm.id }),
		]);

		expect(historicalChats.map(({ id }) => id)).toEqual([sharedChat.id]);
		expect(secondSwarmChats.map(({ id }) => id)).toEqual([sharedChat.id]);
	}, 30_000);
});
