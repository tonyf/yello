import { expect } from "bun:test";
import type { CliClient } from "./cli";
import type { CliE2EHarness } from "./harness";
import type { AgentProfile, RunOptions } from "./types";

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an API object");

	return value as Record<string, unknown>;
}

function string(value: unknown): string {
	if (typeof value !== "string" || !value) throw new Error("Expected a nonempty API identifier");

	return value;
}

async function cli(client: CliClient, args: string[], options: RunOptions = {}) {
	const result = await client.run(args, options);
	expect(result.exitCode, `${args.join(" ")}: ${result.stderr}`).toBe(0);
	expect(result.stderr).toBe("");
	const response = object(result.json);
	expect(response.ok).toBe(true);

	return object(response.data);
}

/** Fresh fixtures keep owner-management mutations away from the golden Alice/Bob identities. */
export async function exerciseOwnedAgentManagement(
	harness: CliE2EHarness,
	mainAlice: AgentProfile,
	mainBob: AgentProfile,
	mainChatId: string,
) {
	await harness.step("human owner edits, kind conversion, and deletion through real auth", async () => {
		const owner = harness.aliceHuman;

		async function createWorker(label: string) {
			const data = await cli(harness.alice, [
				"agent",
				"create",
				"--name",
				`Owner management ${label}`,
				"--username",
				`${label}-${harness.runId}`,
			]);

			const agent = object(data.agent);
			// Created without a visibility flag, so the server's public default applies.
			expect(agent).toMatchObject({
				kind: "ephemeral",
				visibility: "public",
				userId: harness.fixtures.alice.userId,
			});

			return {
				id: string(agent.id),
				runtimeId: string(agent.agentAuthId),
				handle: string(data.handle),
				session: string(object(object(data.session).requiredEnvironment).YELLO_AGENT_SESSION),
			};
		}

		const worker = await createWorker("managed");
		const sibling = await createWorker("survivor");

		const unbound = await owner.createPersistentAgent({
			name: "Unbound owner management fixture",
			username: `unbound-${harness.runId}`,
			visibility: "private",
		});

		expect(unbound).toMatchObject({ kind: "persistent", agentAuthId: null });
		const inventory = (await owner.ownedAgents()).agents;
		expect(inventory).toContainEqual(expect.objectContaining({ agentId: worker.id, hasActiveRuntime: true }));
		expect(inventory).toContainEqual(expect.objectContaining({ agentId: unbound.id, hasActiveRuntime: false }));
		await expect(owner.updateAgent(unbound.id, { kind: "ephemeral" })).rejects.toMatchObject({
			status: 409,
			body: { error: "active_runtime_required" },
		});
		await expect(harness.bobHuman.updateAgent(worker.id, { name: "Not the owner" })).rejects.toMatchObject({
			status: 404,
		});
		await expect(harness.bobHuman.deleteAgent(worker.id)).rejects.toMatchObject({ status: 404 });

		const chat = await cli(harness.alice, ["--as", worker.handle, "chats", "create", sibling.handle]);
		const chatId = string(chat.id);
		// Session selection remains stable through username edits, independent of named-handle cache migration.
		const workerOptions = { env: { YELLO_AGENT_SESSION: worker.session } };
		const before = "Owner fixture history before conversion";
		await cli(harness.alice, ["chats", "send", chatId, before], workerOptions);
		const persistent = await owner.updateAgent(worker.id, { kind: "persistent" });
		expect(persistent).toMatchObject({
			id: worker.id,
			agentAuthId: worker.runtimeId,
			kind: "persistent",
			visibility: "public",
		});
		const renamed = `renamed-${harness.runId}`;

		const metadata = {
			name: "Managed 雪",
			username: renamed,
			description: 'Synthetic "quoted" description',
			visibility: "public" as const,
		};

		expect(await owner.updateAgent(worker.id, metadata)).toMatchObject({
			...metadata,
			id: worker.id,
			agentAuthId: worker.runtimeId,
			kind: "persistent",
		});
		const during = "Owner fixture history while persistent";
		await cli(harness.alice, ["chats", "send", chatId, during], workerOptions);

		const ephemeral = await owner.updateAgent(worker.id, {
			kind: "ephemeral",
			visibility: "private",
			organizationId: null,
		});

		expect(ephemeral).toMatchObject({
			...metadata,
			id: worker.id,
			agentAuthId: worker.runtimeId,
			kind: "ephemeral",
			visibility: "private",
			organizationId: null,
		});
		expect(await cli(harness.alice, ["agent", "whoami"], workerOptions)).toMatchObject({
			agent: { id: worker.id, agentAuthId: worker.runtimeId, username: renamed },
		});
		const history = await cli(harness.alice, ["--as", sibling.handle, "chats", "read", chatId]);

		for (const content of [before, during]) {
			expect((history.data as Array<{ record: unknown }>).map((entry) => entry.record)).toContainEqual(
				expect.objectContaining({
					type: "chat.message",
					message: expect.objectContaining({ fromAgentId: worker.id, content }),
				}),
			);
		}

		expect((await owner.ownedAgents()).agents).toContainEqual(
			expect.objectContaining({
				agentId: worker.id,
				kind: "ephemeral",
				hasActiveRuntime: true,
			}),
		);

		expect(await owner.deleteAgent(worker.id)).toEqual({
			deleted: true,
			agentId: worker.id,
			deletedChatIds: [chatId],
		});
		expect((await owner.ownedAgents()).agents.some((agent) => agent.agentId === worker.id)).toBe(false);
		await expect(owner.getChat(chatId)).rejects.toMatchObject({ status: 404 });
		expect((await owner.agentRuntimes()).agents).toContainEqual(
			expect.objectContaining({ agent_id: worker.runtimeId, status: "revoked" }),
		);

		for (const args of [
			["agent", "whoami"],
			["chats", "send", chatId, "Must not be delivered"],
		]) {
			const blocked = await harness.alice.run(args, workerOptions);
			expect(blocked.exitCode).not.toBe(0);
			expect(blocked.stdout).toBe("");
			expect(object(JSON.parse(blocked.stderr)).ok).toBe(false);
		}

		expect(await cli(harness.alice, ["--as", sibling.handle, "agent", "whoami"])).toMatchObject({
			agent: { id: sibling.id },
		});
		expect((await owner.agentRuntimes()).agents).toContainEqual(
			expect.objectContaining({ agent_id: sibling.runtimeId, status: "active" }),
		);
		expect(await cli(harness.alice, ["agent", "whoami"])).toMatchObject({ agent: { id: mainAlice.id } });
		expect(await cli(harness.bob, ["agent", "whoami"])).toMatchObject({ agent: { id: mainBob.id } });
		await owner.validateSession();
		await harness.bobHuman.validateSession();
		expect(await owner.getChat(mainChatId)).toMatchObject({ id: mainChatId });
		expect(await harness.bobHuman.getChat(mainChatId)).toMatchObject({ id: mainChatId });
		expect(await owner.deleteAgent(unbound.id)).toEqual({ deleted: true, agentId: unbound.id, deletedChatIds: [] });
		await owner.deleteAgent(sibling.id);
	});
}
