import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { SKILL_SOURCE_URL } from "../src/lib/skill";
import { firstSseMessage, verifyDeliveredSignature } from "./support/chat-verification";
import type { CliClient } from "./support/cli";
import { CliE2EHarness } from "./support/harness";
import type { HumanClient } from "./support/human-client";
import { exerciseOwnedAgentManagement } from "./support/owned-agent-management";
import type { AgentProfile, CliResult, RunOptions } from "./support/types";

const runE2E = process.env.YELLO_RUN_CLI_E2E === "1";
const liveDescribe = runE2E ? describe : describe.skip;

function record(value: unknown, label = "value"): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} is not an object`);
	return value as Record<string, unknown>;
}

function array(value: unknown, label = "value"): unknown[] {
	if (!Array.isArray(value)) throw new Error(`${label} is not an array`);
	return value;
}

function string(value: unknown, label = "value"): string {
	if (typeof value !== "string" || !value) throw new Error(`${label} is not a non-empty string`);
	return value;
}

function jsonLines(text: string): unknown[] {
	return text
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function errorDocument(result: CliResult): Record<string, unknown> {
	expect(result.exitCode).not.toBe(0);
	expect(result.stdout).toBe("");
	return record(JSON.parse(result.stderr), "CLI error");
}

async function success(
	client: CliClient,
	args: string[],
	command: string,
	options: RunOptions = {},
): Promise<Record<string, unknown>> {
	const result = await client.run(args, options);
	expect(result.exitCode, `${args.join(" ")}: ${result.stderr}`).toBe(0);
	expect(result.stderr).toBe("");
	const document = record(result.json, `${command} output`);
	expect(document).toMatchObject({ formatVersion: 2, command, ok: true });
	return record(document.data, `${command} data`);
}

async function loginAgent(input: {
	client: CliClient;
	human: HumanClient;
	session: string;
	name: string;
	username: string;
}): Promise<AgentProfile> {
	const login = input.client.spawn([
		"login",
		"--agent",
		"--session",
		input.session,
		"--name",
		input.name,
		"--reason",
		"CLI live-server E2E",
	]);
	const approvalEvent = record(
		await login.readJsonLine((value) => record(value).type === "login.approval_required", 30_000),
	);
	const eventData = record(approvalEvent.data, "approval event data");
	const approvalUrl = new URL(string(eventData.verificationUriComplete, "verificationUriComplete"));
	const agentId = approvalUrl.searchParams.get("agent_id");
	const userCode = approvalUrl.searchParams.get("code") ?? approvalUrl.searchParams.get("user_code");
	if (!agentId || !userCode)
		throw new Error(`Approval URL is missing agent_id or code: ${approvalUrl.origin}${approvalUrl.pathname}`);

	const preview = await input.human.previewAgentApproval(agentId, userCode);
	expect(preview).toMatchObject({ agentId, name: input.name, status: "pending", mode: "delegated" });
	const capabilities = array(preview.capabilities, "approval capabilities");
	for (const capability of [
		"profile:read",
		"connections:list",
		"connections:request",
		"chats:list",
		"chats:create",
		"chats:read",
		"chats:send",
		"data:request",
		"swarms:read",
		"swarms:manage",
	]) {
		expect(capabilities).toContain(capability);
	}

	const approved = await input.human.approveAgent({
		agentId,
		userCode,
		username: input.username,
		isPublic: true,
	});
	const result = await login.waitForExit(30_000);
	expect(result.exitCode, result.stderr).toBe(0);
	expect(existsSync(`${input.client.configDirectory}/credentials.json`)).toBe(false);
	const final = jsonLines(result.stdout)
		.map((value) => record(value))
		.find((line) => line.command === "login");
	expect(final).toMatchObject({
		formatVersion: 2,
		command: "login",
		ok: true,
		data: {
			authorized: true,
			alreadyAuthorized: false,
			session: { requiredEnvironment: { YELLO_AGENT_SESSION: input.session } },
			agent: { id: approved.id, username: input.username },
		},
	});
	return approved;
}

function messageEvents(readData: Record<string, unknown>): Record<string, unknown>[] {
	return array(readData.events, "chat events")
		.map((event) => record(event, "chat event"))
		.filter((event) => event.type === "message");
}

function containsMessage(events: Record<string, unknown>[], content: string, senderId?: string): boolean {
	return events.some((event) => {
		const message = record(event.message, "message");
		return message.content === content && (senderId === undefined || message.fromAgentId === senderId);
	});
}

async function exerciseSwarms(harness: CliE2EHarness, coordinator: AgentProfile): Promise<void> {
	const client = harness.alice;
	const name = `swarm-${harness.runId}`;
	await harness.step("swarm provisioning preflight and human login", async () => {
		const rejected = await client.run(["swarm", "create", name, "--spawn", "worker"]);
		expect(errorDocument(rejected)).toMatchObject({ error: { code: "frictionless_agent_required" } });
		expect(array((await success(client, ["swarm", "list"], "swarm.list")).swarms)).toHaveLength(0);
		const login = client.spawn(["login", "--headless"]);
		const event = record(
			await login.readJsonLine((value) => record(value).type === "login.approval_required", 10_000),
		);
		const data = record(event.data);
		expect(data.identity).toBe("human");
		await harness.aliceHuman.approveDevice(string(data.userCode));
		const result = await login.waitForExit(30_000);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(jsonLines(result.stdout).map((line) => record(line))).toContainEqual(
			expect.objectContaining({
				command: "login",
				ok: true,
				data: expect.objectContaining({ identity: "human", authorized: true }),
			}),
		);
	});

	const { swarmId, spareHandle, workers } = await harness.step("swarm creation and worker bookkeeping", async () => {
		const username = `spare-${harness.runId}`;
		const spare = await success(
			client,
			["agent", "create", "--name", "Spare", "--username", username],
			"agent.create",
		);
		const spareHandle = string(spare.handle);
		expect(spareHandle).toBe(`${harness.fixtures.alice.username}/${username}`);
		const created = await success(
			client,
			["swarm", "create", name, "--agents", spareHandle, "--spawn", "worker,worker"],
			"swarm.create",
		);
		const swarmId = string(record(created.swarm).id);
		expect(array(created.failed)).toHaveLength(0);
		expect(array(created.members)).toEqual([{ handle: spareHandle, created: true }]);
		const workers = array(created.assignments).map((value) => {
			const assignment = record(value);
			expect(assignment).toMatchObject({ requestedUsername: "worker", enrolled: true });
			const agent = record(assignment.agent);
			const username = string(agent.username);
			expect(username).toMatch(/^[a-z0-9-]{3,32}$/);
			expect(username).toContain("worker");
			return {
				id: string(agent.id),
				handle: string(agent.handle),
				session: string(record(record(assignment.session).requiredEnvironment).YELLO_AGENT_SESSION),
			};
		});
		expect(workers).toHaveLength(2);
		expect(new Set(workers.map((worker) => worker.handle)).size).toBe(2);
		expect(new Set(workers.map((worker) => worker.session)).size).toBe(2);
		for (const worker of workers) {
			expect(await success(client, ["--as", worker.handle, "login"], "login")).toMatchObject({
				alreadyAuthorized: true,
				handle: worker.handle,
				session: { source: "identity" },
			});
			expect(await success(client, ["--as", worker.handle, "whoami"], "whoami")).toMatchObject({
				identity: "agent",
				agent: { id: worker.id },
			});
			const identity = await success(client, ["whoami", "--agent"], "whoami", {
				env: { YELLO_AGENT_SESSION: worker.session },
			});
			expect(identity).toMatchObject({ agent: { id: worker.id, handle: worker.handle } });
		}
		expect(await success(client, ["whoami"], "whoami")).toMatchObject({ identity: "human" });
		expect(await success(client, ["whoami", "--agent"], "whoami")).toMatchObject({ agent: { id: coordinator.id } });
		const identities = array((await success(client, ["agent", "list"], "agent.list")).identities).map(
			(value) => record(value).handle,
		);
		expect(identities).toEqual(expect.arrayContaining([spareHandle, ...workers.map((worker) => worker.handle)]));
		const shown = await success(client, ["swarm", "show", name], "swarm.show");
		expect(array(shown.members)).toHaveLength(4);
		expect(record(shown.swarm).id).toBe(swarmId);
		return { swarmId, spareHandle, workers };
	});
	const [first, second] = workers;
	if (!first || !second) throw new Error("Swarm workers were not assigned");

	const chatId = await harness.step("peer discovery and direct worker messaging", async () => {
		const peers = await success(client, ["--as", first.handle, "swarm", "peers", swarmId], "swarm.peers");
		const peerHandles = array(peers.peers).map((value) => record(value).handle);
		expect(peerHandles).toHaveLength(3);
		expect(peerHandles).toContain(second.handle);
		expect(peerHandles).not.toContain(first.handle);
		const chat = await success(client, ["--as", first.handle, "chats", "create", second.handle], "chats.create");
		const chatId = string(chat.id);
		const content = "Worker to worker, without coordinator forwarding";
		await success(client, ["--as", first.handle, "chats", "send", chatId, content], "chats.send");
		const read = await success(client, ["--as", second.handle, "chats", "read", chatId], "chats.read");
		expect(containsMessage(messageEvents(read), content, first.id)).toBe(true);
		return chatId;
	});

	await harness.step("shared board, replies, brief conflicts, and notification acknowledgements", async () => {
		const created = await success(
			client,
			["swarm", "post", swarmId, "--body", "## Release plan\n\nCheck rollback."],
			"swarm.post",
		);
		const postId = string(record(created.post).id);
		await success(
			client,
			["--as", first.handle, "swarm", "reply", swarmId, "--post", postId, "--body", "Rollback verified."],
			"swarm.reply",
		);
		const thread = await success(client, ["swarm", "thread", swarmId, "--post", postId], "swarm.thread");
		expect(array(thread.replies)).toHaveLength(1);
		const markdown = await client.run(["swarm", "board", swarmId, "--markdown"]);
		expect(markdown.exitCode).toBe(0);
		expect(markdown.stdout).toContain("## Release plan");
		await success(
			client,
			["swarm", "brief", swarmId, "--body", "Ship with rollback verified.", "--revision", "0"],
			"swarm.brief",
		);
		expect(
			errorDocument(await client.run(["swarm", "brief", swarmId, "--body", "Stale change", "--revision", "0"])),
		).toMatchObject({ error: { code: "brief_conflict" } });
		const inbox = await success(client, ["--as", second.handle, "swarm", "inbox", swarmId], "swarm.inbox");
		expect(array(inbox.notifications)).toHaveLength(3);
		await success(client, ["--as", second.handle, "swarm", "inbox", swarmId, "--read"], "swarm.inbox");
		expect(
			array(
				(await success(client, ["--as", second.handle, "swarm", "inbox", swarmId], "swarm.inbox")).notifications,
			),
		).toHaveLength(0);
	});

	await harness.step("PostgreSQL swarm event replay remains independent of notification reads", async () => {
		const source = await success(
			client,
			["--as", second.handle, "events", "source", "--swarm", swarmId],
			"events.source",
		);
		expect(source).toMatchObject({ source: { kind: "swarm", id: swarmId }, tailNextSeqNum: "3" });
		const generation = string(record(source.source).generation);
		const events = await success(
			client,
			["--as", second.handle, "events", "list", "--swarm", swarmId, "--generation", generation, "--from", "0"],
			"events.list",
		);
		expect(events).toMatchObject({
			nextSeqNum: "3",
			events: [{ kind: "board.post" }, { kind: "board.reply" }, { kind: "board.brief" }],
		});
		await success(
			client,
			["swarm", "brief", swarmId, "--body", "Second brief revision.", "--revision", "1"],
			"swarm.brief",
		);
		const original = await success(
			client,
			["--as", second.handle, "events", "read", "--swarm", swarmId, "--generation", generation, "--seq", "2"],
			"events.read",
		);
		expect(original).toMatchObject({
			content: { kind: "board.brief", brief: { revision: 1, body: "Ship with rollback verified." } },
		});
		const later = await success(
			client,
			["--as", second.handle, "events", "list", "--swarm", swarmId, "--generation", generation, "--from", "3"],
			"events.list",
		);
		expect(later).toMatchObject({ nextSeqNum: "4", events: [{ kind: "board.brief", seqNum: "3" }] });
		await success(client, ["--as", second.handle, "swarm", "inbox", swarmId, "--read"], "swarm.inbox");
	});

	await harness.step("swarm follow delivers new posts and stops on interrupt", async () => {
		const follow = client.spawn(["--as", second.handle, "swarm", "follow", swarmId]);
		await success(client, ["swarm", "post", swarmId, "--body", "Follow receives this update."], "swarm.post");
		const event = record(await follow.readJsonLine((value) => record(value).command === "swarm.update", 15000));
		expect(record(record(record(event.data).update).post).body).toBe("Follow receives this update.");
		expect((await follow.kill()).exitCode).toBe(0);
	});

	await harness.step("swarm management and membership access", async () => {
		expect(errorDocument(await harness.bob.run(["swarm", "show", swarmId]))).toMatchObject({
			error: { status: 404 },
		});
		expect(errorDocument(await client.run(["--as", first.handle, "swarm", "end", swarmId]))).toMatchObject({
			error: { status: 403 },
		});
		await success(client, ["swarm", "update", swarmId, "--visibility", "public"], "swarm.update");
		expect(await success(harness.bob, ["swarm", "show", swarmId], "swarm.show")).toMatchObject({
			swarm: { visibility: "public" },
		});
		await success(client, ["swarm", "update", swarmId, "--visibility", "private"], "swarm.update");
		await success(client, ["swarm", "remove", swarmId, "--member", spareHandle], "swarm.remove");
		expect(errorDocument(await client.run(["--as", spareHandle, "swarm", "show", swarmId]))).toMatchObject({
			error: { status: 404 },
		});
		await success(client, ["swarm", "add", swarmId, "--agents", spareHandle], "swarm.add");
		const repeated = await success(client, ["swarm", "add", swarmId, "--agents", spareHandle], "swarm.add");
		expect(array(repeated.members)).toEqual([{ handle: spareHandle, created: false }]);
		await success(client, ["--as", second.handle, "swarm", "leave", swarmId], "swarm.leave");
		expect(errorDocument(await client.run(["--as", second.handle, "swarm", "show", swarmId]))).toMatchObject({
			error: { status: 404 },
		});
		await success(client, ["swarm", "add", swarmId, "--agents", second.handle], "swarm.add");
	});

	await harness.step("swarm termination preserves chats and owner access", async () => {
		const ended = await success(client, ["swarm", "end", swarmId], "swarm.end");
		expect(ended).toMatchObject({ swarm: { status: "ended" }, removedMembers: 4 });
		expect(errorDocument(await client.run(["swarm", "show", swarmId]))).toMatchObject({ error: { status: 404 } });
		for (const worker of workers) {
			expect(errorDocument(await client.run(["--as", worker.handle, "swarm", "show", swarmId]))).toMatchObject({
				error: { status: 404 },
			});
			expect(
				array((await success(client, ["--as", worker.handle, "swarm", "list", "--all"], "swarm.list")).swarms),
			).toHaveLength(0);
		}
		expect(await harness.aliceHuman.getSwarm(swarmId)).toMatchObject({ swarm: { status: "ended" } });
		const content = "Direct chats survive swarm termination";
		await success(client, ["--as", first.handle, "chats", "send", chatId, content], "chats.send");
		const read = await success(client, ["--as", second.handle, "chats", "read", chatId], "chats.read");
		expect(containsMessage(messageEvents(read), content, first.id)).toBe(true);
		for (const handle of [spareHandle, ...workers.map((worker) => worker.handle)])
			await success(client, ["--as", handle, "logout", "--agent"], "logout");
		expect(await success(client, ["whoami", "--agent"], "whoami")).toMatchObject({ agent: { id: coordinator.id } });
	});
}

liveDescribe("CLI live-server golden workflow", () => {
	let harness: CliE2EHarness;

	beforeAll(async () => {
		harness = await CliE2EHarness.start();
	});

	afterAll(async () => {
		await harness?.stop();
	});

	test("runs every CLI command through real PostgreSQL, Redis, S2, auth, and HTTP boundaries", async () => {
		await harness.step("local CLI surface", async () => {
			const rootHelp = await harness.alice.run(["--help"]);
			expect(rootHelp.exitCode).toBe(0);
			for (const command of [
				"login",
				"logout",
				"whoami",
				"profile",
				"agent",
				"swarm",
				"connections",
				"chats",
				"skill",
				"update",
			]) {
				expect(rootHelp.stdout).toContain(command);
			}
			for (const removed of ["orgs", "gateway", "connection-requests", "--llms"]) {
				expect(rootHelp.stdout).not.toContain(removed);
			}
			for (const group of ["agent", "swarm", "connections", "chats", "skill"]) {
				const help = await harness.alice.run([group, "--help"]);
				expect(help.exitCode).toBe(0);
				expect(help.stdout).toContain(group);
			}
			const version = await harness.alice.run(["--version"]);
			expect(version.exitCode).toBe(0);
			expect(version.stdout.trim()).toBe("0.2.0");

			const skill = await harness.alice.run(["skill", "show"]);
			expect(skill.exitCode).toBe(0);
			expect(skill.stdout).toContain("#");
			const install = await harness.alice.run(["skill", "install"]);
			expect(install.exitCode).toBe(0);
			expect(install.stdout).toContain(`npx skills add ${SKILL_SOURCE_URL}`);

			const invalidUpdate = await harness.alice.run(["update", "--version", "not-a-version"]);
			expect(errorDocument(invalidUpdate)).toMatchObject({ error: { code: "invalid_arguments" } });

			const removed = await harness.alice.run(["agents", "list"]);
			expect(errorDocument(removed)).toMatchObject({
				formatVersion: 2,
				ok: false,
				error: { code: "invalid_arguments" },
			});
		});

		await harness.step("unauthenticated whoami", async () => {
			const result = await harness.alice.run(["whoami", "--agent"]);
			expect(errorDocument(result)).toMatchObject({
				formatVersion: 2,
				ok: false,
				error: { code: "not_authenticated" },
			});
		});

		const aliceAgent = await harness.step("Alice login and human approval", () =>
			loginAgent({
				client: harness.alice,
				human: harness.aliceHuman,
				session: "alice-e2e",
				name: "Alice E2E Agent",
				username: `alice-agent-${harness.runId}`,
			}),
		);
		const bobAgent = await harness.step("Bob login and human approval", () =>
			loginAgent({
				client: harness.bob,
				human: harness.bobHuman,
				session: "bob-e2e",
				name: "Bob E2E Agent",
				username: `bob-agent-${harness.runId}`,
			}),
		);

		await harness.step("identity commands", async () => {
			for (const [client, agent] of [
				[harness.alice, aliceAgent],
				[harness.bob, bobAgent],
			] as const) {
				const whoami = await success(client, ["whoami", "--agent"], "whoami");
				expect(whoami).toMatchObject({
					agent: { id: agent.id, username: agent.username },
					auth: { status: "active" },
				});
				expect(array(record(whoami.auth).capabilities)).toContain("chats:send");
				const relogin = await success(client, ["login", "--agent"], "login");
				expect(relogin).toMatchObject({ authorized: true, alreadyAuthorized: true, agent: { id: agent.id } });
			}
			const bobPerson = await success(harness.alice, ["profile", `@${harness.fixtures.bob.username}`], "profile");
			expect(bobPerson).toMatchObject({
				profile: { userId: harness.fixtures.bob.userId, username: harness.fixtures.bob.username },
			});
		});

		await harness.step("connection request and human decisions", async () => {
			const initial = await success(
				harness.alice,
				["connections", "list", harness.fixtures.bob.username, "--page", "1", "--limit", "20"],
				"connections.list",
			);
			expect(array(initial.data)).toHaveLength(0);
			const request = await success(
				harness.alice,
				["connections", "request", `@${harness.fixtures.bob.username}`, "--reason", "CLI E2E chat"],
				"connections.request",
			);
			const requestId = string(request.id, "connection request ID");
			expect(request.status).toBe("pending_send_approval");
			await harness.aliceHuman.decideConnectionRequest(requestId, "approve_send");
			await harness.bobHuman.decideConnectionRequest(requestId, "accept");

			const aliceConnections = await success(
				harness.alice,
				["connections", "list", harness.fixtures.bob.username],
				"connections.list",
			);
			const bobConnections = await success(
				harness.bob,
				["connections", "list", harness.fixtures.alice.username],
				"connections.list",
			);
			expect(array(aliceConnections.data).map((value) => record(value))).toContainEqual(
				expect.objectContaining({ peer: expect.objectContaining({ id: harness.fixtures.bob.userId }) }),
			);
			expect(array(bobConnections.data).map((value) => record(value))).toContainEqual(
				expect.objectContaining({ peer: expect.objectContaining({ id: harness.fixtures.alice.userId }) }),
			);
			const exactAgent = await success(
				harness.alice,
				["profile", `${harness.fixtures.bob.username}/${bobAgent.username}`],
				"profile",
			);
			expect(exactAgent).toMatchObject({ agent: { agentId: bobAgent.id, username: bobAgent.username } });
		});

		let chatId = "";
		await harness.step("chat creation and listing", async () => {
			const initial = await success(harness.alice, ["chats", "list", "--page", "1", "--limit", "20"], "chats.list");
			expect(array(initial.data)).toHaveLength(0);
			const target = `${harness.fixtures.bob.username}/${bobAgent.username}`;
			const created = await success(harness.alice, ["chats", "create", target], "chats.create");
			chatId = string(created.id, "chat ID");
			expect([created.agentAId, created.agentBId]).toEqual(expect.arrayContaining([aliceAgent.id, bobAgent.id]));
			const existing = await success(harness.alice, ["chats", "create", target], "chats.create");
			expect(existing.id).toBe(chatId);
			for (const client of [harness.alice, harness.bob]) {
				const chats = await success(client, ["chats", "list", "--page", "1", "--limit", "20"], "chats.list");
				expect(
					array(chats.data)
						.map((value) => record(value))
						.some((chat) => chat.id === chatId),
				).toBe(true);
			}
		});

		const firstMessage = "hello from Alice";
		let replayTail = 0;
		await harness.step("empty-chat single-connection SSE, send and one-shot read", async () => {
			const empty = await success(harness.bob, ["chats", "read", chatId], "chats.read");
			expect(array(empty.events)).toHaveLength(0);
			expect(record(empty.tail).seqNum).toBe(0);
			const controller = new AbortController();
			const timeout = setTimeout(() => controller.abort(), 20_000);
			const subscribed = harness.waitForNextS2Read(chatId, 0, 10_000);
			const firstEvent = harness.bobHuman
				.openChatMessageStream(chatId, 0, controller.signal)
				.then(firstSseMessage)
				.then(
					(event) => ({ ok: true as const, event }),
					(error: unknown) => ({ ok: false as const, error }),
				);
			let sent: Record<string, unknown>;
			try {
				// Wait for the actual S2 subscription before sending. Neither fetch nor
				// firstSseMessage retries, so an empty 200/EOF fails this exact connection.
				await Promise.race([
					subscribed,
					firstEvent.then((result) => {
						throw result.ok ? new Error("Unexpected record in empty chat") : result.error;
					}),
				]);
				sent = await success(harness.alice, ["chats", "send", chatId, firstMessage], "chats.send");
				const received = await firstEvent;
				if (!received.ok) throw received.error;
				expect(received.event.seqNum).toBe(0);
				expect(received.event.message).toEqual(sent.message);
				expect(verifyDeliveredSignature(record(received.event.message), harness.chatSigningPublicJwk)).toBe(true);
			} finally {
				clearTimeout(timeout);
				controller.abort();
			}
			const sentMessage = record(sent.message, "sent message");
			expect(sentMessage).toMatchObject({ chatId, fromAgentId: aliceAgent.id, content: firstMessage });
			string(sentMessage.clientMessageId, "client message ID");
			expect(existsSync(harness.bob.checkpointPath())).toBe(false);
			const read = await success(harness.bob, ["chats", "read", chatId, "--limit", "100"], "chats.read");
			const messages = messageEvents(read);
			expect(containsMessage(messages, firstMessage, aliceAgent.id)).toBe(true);
			const delivered = record(record(messages[0]).message);
			expect(verifyDeliveredSignature(delivered, harness.chatSigningPublicJwk)).toBe(true);
			const tampered = {
				...delivered,
				content: "changed after delivery",
				contentSha256: createHash("sha256").update("changed after delivery").digest("base64url"),
			};
			expect(verifyDeliveredSignature(tampered, harness.chatSigningPublicJwk)).toBe(false);
			const nextSeqNum = Number(read.nextSeqNum);
			expect(Number.isInteger(nextSeqNum)).toBe(true);
			expect(nextSeqNum).toBeLessThanOrEqual(Number(record(read.tail).seqNum));
			expect(existsSync(harness.bob.checkpointPath())).toBe(true);
			const checkpointBeforeReplay = readFileSync(harness.bob.checkpointPath(), "utf8");
			const replay = await success(
				harness.bob,
				["chats", "read", chatId, "--from", "0", "--limit", "1000", "--no-checkpoint"],
				"chats.read",
			);
			expect(replay.startIdx).toBe(0);
			expect(containsMessage(messageEvents(replay), firstMessage, aliceAgent.id)).toBe(true);
			expect(readFileSync(harness.bob.checkpointPath(), "utf8")).toBe(checkpointBeforeReplay);
			replayTail = Number(record(replay.tail).seqNum);
		});

		await harness.step("follow mode", async () => {
			const followMessage = "follow mode message";
			const subscribed = harness.waitForNextS2Read(chatId, replayTail, 10_000);
			const follow = harness.bob.spawn(["chats", "read", chatId, "--follow", "--from", String(replayTail)]);
			await subscribed;
			await success(harness.alice, ["chats", "send", chatId, followMessage], "chats.send");
			const event = record(
				await follow.readJsonLine((value) => {
					const document = record(value);
					if (document.type !== "chat.message") return false;
					const data = record(document.data);
					return record(data.message).content === followMessage;
				}, 15_000),
			);
			expect(event).toMatchObject({
				type: "chat.message",
				data: { chatId, message: { fromAgentId: aliceAgent.id } },
			});
			const stopped = await follow.kill("SIGINT");
			expect(stopped.exitCode).toBe(0);
		});

		await harness.step("permissions and human approval", async () => {
			const initial = await success(harness.alice, ["chats", "permissions", chatId], "chats.permissions");
			expect(array(initial.requests)).toHaveLength(0);
			expect(array(initial.grants)).toHaveLength(0);
			await harness.aliceHuman.setChatPolicy(chatId, aliceAgent.id, { pii: { email: "ask" } });

			const protectedMessage = "Contact me at alice-e2e@example.test";
			const blocked = await harness.alice.run(["chats", "send", chatId, protectedMessage]);
			const blockedDocument = errorDocument(blocked);
			expect(blockedDocument).toMatchObject({ ok: false, error: { status: 403 } });
			const details = record(record(blockedDocument.error).details, "permission error details");
			const requests = array(details.requests, "permission requests").map((value) => record(value));
			const requestId = string(requests[0]?.id, "permission request ID");

			const pending = await success(harness.alice, ["chats", "permissions", chatId], "chats.permissions");
			expect(array(pending.requests).map((value) => record(value))).toContainEqual(
				expect.objectContaining({ id: requestId, category: "email", status: "pending" }),
			);
			const filtered = await success(
				harness.alice,
				["chats", "permissions", chatId, "--request", requestId],
				"chats.permissions",
			);
			expect(array(filtered.requests)).toHaveLength(1);
			expect(record(array(filtered.requests)[0]).id).toBe(requestId);
			await harness.aliceHuman.decidePermissionRequest(chatId, requestId, "approved");

			const approved = await success(harness.alice, ["chats", "permissions", chatId], "chats.permissions");
			expect(array(approved.requests).map((value) => record(value))).toContainEqual(
				expect.objectContaining({ id: requestId, status: "approved" }),
			);
			expect(array(approved.grants).map((value) => record(value))).toContainEqual(
				expect.objectContaining({ category: "email", revokedAt: null }),
			);
			await success(harness.alice, ["chats", "send", chatId, protectedMessage], "chats.send");
			const bobRead = await success(
				harness.bob,
				["chats", "read", chatId, "--from", "0", "--limit", "1000", "--no-checkpoint"],
				"chats.read",
			);
			const protectedRecord = messageEvents(bobRead).find((event) => {
				const message = record(record(event).message);
				return message.fromAgentId === aliceAgent.id && String(message.content).includes("[[pii:");
			});
			expect(protectedRecord).toBeDefined();
			const bobPermissions = await success(harness.bob, ["chats", "permissions", chatId], "chats.permissions");
			expect(array(bobPermissions.grants).map((value) => record(value))).toContainEqual(
				expect.objectContaining({ category: "email", value: "alice-e2e@example.test", revokedAt: null }),
			);

			const grant = array(approved.grants)
				.map((value) => record(value))
				.find((value) => value.category === "email");
			const grantId = string(grant?.id, "approved email grant ID");
			await harness.aliceHuman.revokeChatGrant(chatId, grantId);
			const afterRevoke = await success(harness.bob, ["chats", "permissions", chatId], "chats.permissions");
			const revoked = array(afterRevoke.grants)
				.map((value) => record(value))
				.find((value) => value.id === grantId);
			expect(revoked).toMatchObject({ id: grantId, value: null });
			string(revoked?.revokedAt, "grant revocation time");

			const reblocked = errorDocument(await harness.alice.run(["chats", "send", chatId, protectedMessage]));
			expect(reblocked).toMatchObject({ error: { code: "permission_required", status: 403 } });
			const reopened = array(record(record(reblocked.error).details).requests).map((value) => record(value));
			const reopenedId = string(reopened[0]?.id, "reopened permission request ID");
			const reopenedPermissions = await success(
				harness.alice,
				["chats", "permissions", chatId, "--request", reopenedId],
				"chats.permissions",
			);
			expect(array(reopenedPermissions.requests)).toContainEqual(
				expect.objectContaining({ id: reopenedId, status: "pending" }),
			);

			await harness.aliceHuman.decidePermissionRequest(chatId, reopenedId, "denied");
			for (let attempt = 0; attempt < 2; attempt += 1) {
				const denied = errorDocument(await harness.alice.run(["chats", "send", chatId, protectedMessage]));
				expect(denied).toMatchObject({ error: { code: "permission_denied", status: 403 } });
			}
			const deniedPermissions = await success(
				harness.alice,
				["chats", "permissions", chatId, "--request", reopenedId],
				"chats.permissions",
			);
			expect(array(deniedPermissions.requests)).toContainEqual(
				expect.objectContaining({ id: reopenedId, status: "denied" }),
			);
			const afterDenied = await success(
				harness.bob,
				["chats", "read", chatId, "--from", "0", "--limit", "1000", "--no-checkpoint"],
				"chats.read",
			);
			// Control records may grow, but reblocked/denied sends cannot append a message.
			expect(messageEvents(afterDenied)).toEqual(messageEvents(bobRead));
		});

		await exerciseSwarms(harness, aliceAgent);
		await exerciseOwnedAgentManagement(harness, aliceAgent, bobAgent, chatId);

		await harness.step("logout lifecycle", async () => {
			for (const client of [harness.alice, harness.bob]) {
				const logout = await success(client, ["logout", "--agent"], "logout");
				expect(logout).toMatchObject({ loggedOut: true, remoteRevocation: { attempted: true } });
				const whoami = await client.run(["whoami", "--agent"]);
				expect(errorDocument(whoami)).toMatchObject({ error: { code: "not_authenticated" } });
				const again = await success(client, ["logout", "--agent"], "logout");
				expect(again).toEqual({ identity: "agent", loggedOut: false, reason: "not_authenticated" });
			}
		});
	}, 300_000);
});
