import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { S2Error } from "@s2-dev/streamstore";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ policy: vi.fn(), getConfig: vi.fn(), reconfigure: vi.fn() }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("./retention-policy", () => ({ chatRetentionPolicy: provider.policy }));

vi.mock("@server/infra/s2", async () => {
	const { S2Error } = await import("@s2-dev/streamstore");

	return {
		getS2Basin: () => ({ streams: { getConfig: provider.getConfig, reconfigure: provider.reconfigure } }),
		isMissingS2Stream: (error: unknown) => error instanceof S2Error && error.status === 404,
	};
});

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { newDirectionalLayout } from "@server/protocol/directional";
import { processChatRetentions, startChatRetentionWorker } from "./retention";

const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

const peer = "10000000-0000-4000-8000-000000000002";

const agent = "20000000-0000-4000-8000-000000000001";

const peerAgent = "20000000-0000-4000-8000-000000000002";

const organization = "30000000-0000-4000-8000-000000000001";

const chatId = "40000000-0000-4000-8000-000000000001";

const layout = newDirectionalLayout(chatId, agent, peerAgent);

beforeAll(async () => {
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort()) {
		if (folder === "20260921005741_chat_retention") await seedChat();
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	}

	expect(await db.select().from(s.chatRetention)).toHaveLength(1);
}, 30_000);

afterAll(() => client.close());

beforeEach(async () => {
	provider.policy.mockReset().mockResolvedValue({ ageSecs: 864000 });
	provider.getConfig.mockReset().mockResolvedValue({ retentionPolicy: { ageSecs: 604800 } });
	provider.reconfigure.mockReset().mockResolvedValue({});
	await db.delete(s.user);
	await db.delete(s.organization);
	await seedChat();
});

async function seedChat() {
	await db.insert(s.user).values(
		[owner, peer].map((id) => ({
			id,
			name: "Owner",
			email: `${id}@example.test`,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.insert(s.organization).values({ id: organization, name: "Team", slug: "team", createdAt: new Date() });
	await db.insert(s.agentProfile).values([
		{
			id: agent,
			userId: owner,
			organizationId: organization,
			name: "Agent",
			username: "agent",
			createdAt: new Date(),
			updatedAt: new Date(),
		},
		{ id: peerAgent, userId: peer, name: "Peer", username: "peer", createdAt: new Date(), updatedAt: new Date() },
	]);
	await db.insert(s.chat).values({ id: chatId, agentAId: agent, agentBId: peerAgent, storage: layout });
}

async function due() {
	await db.update(s.chatRetention).set({ nextCheckAt: new Date(0) });
}

describe("durable retention reconciliation", () => {
	it("queues newly created chats and updates both streams from stored billing scopes", async () => {
		expect(await db.select().from(s.chatRetention)).toHaveLength(1);
		expect(await processChatRetentions()).toBe(1);
		expect(provider.policy).toHaveBeenCalledWith(
			[
				{ userId: owner, organizationId: organization },
				{ userId: peer, organizationId: null },
			],
			expect.any(AbortSignal),
		);

		for (const { streamId } of layout.directions)
			expect(provider.reconfigure).toHaveBeenCalledWith(
				{ stream: streamId, retentionPolicy: { ageSecs: 864000 } },
				expect.anything(),
			);
		expect(await processChatRetentions()).toBe(0);
	});
	it("reconciles upgrades, no-op reads, and subsequent downgrades", async () => {
		provider.policy.mockResolvedValue({ infinite: {} });
		await processChatRetentions();
		expect(provider.reconfigure).toHaveBeenCalledTimes(2);
		provider.getConfig.mockResolvedValue({ retentionPolicy: { infinite: {} } });
		provider.reconfigure.mockClear();
		await due();
		await processChatRetentions();
		expect(provider.reconfigure).not.toHaveBeenCalled();
		provider.policy.mockResolvedValue({ ageSecs: 864000 });
		await due();
		await processChatRetentions();
		expect(provider.reconfigure).toHaveBeenCalledTimes(2);
	});
	it("retries unknown billing without touching retained data", async () => {
		provider.policy.mockRejectedValue(new Error("Billing unavailable"));
		await processChatRetentions();
		expect(provider.reconfigure).not.toHaveBeenCalled();
		const [job] = await db.select().from(s.chatRetention);
		expect(job.attempts).toBe(1);
		expect(job.nextCheckAt.getTime()).toBeGreaterThan(Date.now());
		provider.policy.mockResolvedValue({ infinite: {} });
		await due();
		await processChatRetentions();
		expect((await db.select().from(s.chatRetention))[0].attempts).toBe(0);
	});
	it("retries storage failures and leaves missing streams deleted", async () => {
		provider.getConfig.mockRejectedValueOnce(new Error("S2 unavailable"));
		await processChatRetentions();
		expect((await db.select().from(s.chatRetention))[0].attempts).toBe(1);
		provider.getConfig.mockRejectedValue(new S2Error({ status: 404, message: "stream_not_found" }));
		provider.reconfigure.mockClear();
		await due();
		await processChatRetentions();
		expect(provider.reconfigure).not.toHaveBeenCalled();
		expect((await db.select().from(s.chatRetention))[0].attempts).toBe(0);
	});
	it("drains more than one due batch without waiting for the poll interval", async () => {
		for (let i = 0; i < 25; i++) {
			const id = `50000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
			const newChatId = `60000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
			await db.insert(s.agentProfile).values({
				id,
				userId: peer,
				name: "Peer",
				username: `peer-${i}`,
				createdAt: new Date(),
				updatedAt: new Date(),
			});
			await db.insert(s.chat).values({
				id: newChatId,
				agentAId: agent,
				agentBId: id,
				storage: newDirectionalLayout(newChatId, agent, id),
			});
		}

		const stop = startChatRetentionWorker();

		try {
			await vi.waitFor(() => expect(provider.reconfigure).toHaveBeenCalledTimes(52), { timeout: 5_000 });
		} finally {
			await stop();
		}
	});
	it("leases work so slow storage never holds the database", async () => {
		const storage = Promise.withResolvers<{ retentionPolicy: { ageSecs: number } }>();
		provider.getConfig.mockReturnValueOnce(storage.promise);
		const running = processChatRetentions();
		await vi.waitFor(() => expect(provider.getConfig).toHaveBeenCalled());

		const [leased] = await db.select().from(s.chatRetention);
		expect(leased.leaseToken).not.toBeNull();
		expect(leased.nextCheckAt.getTime()).toBeGreaterThan(Date.now());
		expect(await processChatRetentions()).toBe(0);

		storage.resolve({ retentionPolicy: { ageSecs: 604800 } });
		expect(await running).toBe(1);
		const [done] = await db.select().from(s.chatRetention);
		expect(done.attempts).toBe(0);
		expect(done.leaseToken).toBeNull();
		expect(done.nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
	});
	it("keeps a re-enqueue that lands during reconfiguration", async () => {
		const storage = Promise.withResolvers<{ retentionPolicy: { ageSecs: number } }>();
		provider.getConfig.mockReturnValueOnce(storage.promise);
		const running = processChatRetentions();
		await vi.waitFor(() => expect(provider.getConfig).toHaveBeenCalled());
		await db.update(s.chat).set({ storage: layout }).where(eq(s.chat.id, chatId));

		storage.resolve({ retentionPolicy: { ageSecs: 604800 } });
		// The stale completion leaves the re-enqueued job due, so the same drain processes it again.
		expect(await running).toBe(2);
		expect(provider.getConfig).toHaveBeenCalledTimes(4);
	});
	it("keeps a re-enqueue that lands before a failed attempt backs off", async () => {
		const storage = Promise.withResolvers<never>();
		provider.getConfig.mockReturnValueOnce(storage.promise);
		const running = processChatRetentions();
		await vi.waitFor(() => expect(provider.getConfig).toHaveBeenCalled());
		await db.update(s.chat).set({ storage: layout }).where(eq(s.chat.id, chatId));

		storage.reject(new Error("S2 unavailable"));
		expect(await running).toBe(2);
		const [job] = await db.select().from(s.chatRetention);
		expect(job.attempts).toBe(0);
	});
	it("runs trigger-queued work when the session is ahead of UTC", async () => {
		await client.exec("SET TimeZone = 'Asia/Kolkata'");

		try {
			await processChatRetentions();
			await db.update(s.chat).set({ storage: layout }).where(eq(s.chat.id, chatId));
			expect(await processChatRetentions()).toBe(1);
		} finally {
			await client.exec("RESET TimeZone");
		}
	});
	it("removes queued work with its chat", async () => {
		await db.delete(s.chat).where(eq(s.chat.id, chatId));
		expect(await db.select().from(s.chatRetention)).toHaveLength(0);
		expect(await processChatRetentions()).toBe(0);
	});
});
