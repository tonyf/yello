import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { SKILL_SOURCE_URL } from "../src/lib/skill";
import type { CliClient } from "./support/cli";
import { CliE2EHarness } from "./support/harness";
import type { HumanClient } from "./support/human-client";
import type { AgentProfile, CliResult } from "./support/types";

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

async function success(client: CliClient, args: string[], command: string): Promise<Record<string, unknown>> {
	const result = await client.run(args);
	expect(result.exitCode, `${args.join(" ")}: ${result.stderr}`).toBe(0);
	expect(result.stderr).toBe("");
	const document = record(result.json, `${command} output`);
	expect(document).toMatchObject({ formatVersion: 2, command, ok: true });
	return record(document.data, `${command} data`);
}

async function createAgent(input: {
	client: CliClient;
	human: HumanClient;
	owner: string;
	name: string;
	username: string;
}): Promise<AgentProfile> {
	const create = input.client.spawn(["agent", "create", "--name", input.name, "--reason", "CLI live-server E2E"], {
		human: true,
	});
	const approvalEvent = record(
		await create.readJsonLine((value) => record(value).type === "agent.create.approval_required", 30_000),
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
	]) {
		expect(capabilities).toContain(capability);
	}

	const approved = await input.human.approveAgent({
		agentId,
		userCode,
		username: input.username,
		isPublic: true,
	});
	const result = await create.waitForExit(30_000);
	expect(result.exitCode, result.stderr).toBe(0);
	const handle = `${input.owner}/${input.username}`;
	const final = jsonLines(result.stdout)
		.map((value) => record(value))
		.find((line) => line.command === "agent.create");
	expect(final).toMatchObject({
		formatVersion: 2,
		command: "agent.create",
		ok: true,
		data: {
			authorized: true,
			alreadyAuthorized: false,
			handle,
			agent: { id: approved.id, username: input.username },
		},
		meta: { agent: { id: approved.id, handle } },
	});
	input.client.actAs(handle);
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
			for (const command of ["login", "logout", "whoami", "profile", "connections", "chats", "skill", "update"]) {
				expect(rootHelp.stdout).toContain(command);
			}
			for (const removed of ["orgs", "agents", "gateway", "connection-requests", "--llms"]) {
				expect(rootHelp.stdout).not.toContain(removed);
			}
			for (const group of ["connections", "chats", "skill"]) {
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

		await harness.step("unknown identity", async () => {
			const missing = await harness.alice.run(["whoami", "--as", `${harness.fixtures.alice.username}/nobody`]);
			expect(errorDocument(missing)).toMatchObject({
				formatVersion: 2,
				ok: false,
				error: { code: "unknown_identity", details: { available: [] } },
			});
			const required = await harness.alice.run(["chats", "list"]);
			expect(errorDocument(required)).toMatchObject({ error: { code: "identity_required" } });
		});

		const aliceAgent = await harness.step("Alice agent creation and human approval", () =>
			createAgent({
				client: harness.alice,
				human: harness.aliceHuman,
				owner: harness.fixtures.alice.username,
				name: "Alice E2E Agent",
				username: `alice-agent-${harness.runId}`,
			}),
		);
		const bobAgent = await harness.step("Bob agent creation and human approval", () =>
			createAgent({
				client: harness.bob,
				human: harness.bobHuman,
				owner: harness.fixtures.bob.username,
				name: "Bob E2E Agent",
				username: `bob-agent-${harness.runId}`,
			}),
		);

		await harness.step("identity commands", async () => {
			for (const [client, agent] of [
				[harness.alice, aliceAgent],
				[harness.bob, bobAgent],
			] as const) {
				const whoami = await success(client, ["whoami"], "whoami");
				expect(whoami).toMatchObject({
					handle: client.identity,
					agent: { id: agent.id, username: agent.username },
					auth: { status: "active" },
				});
				expect(array(record(whoami.auth).capabilities)).toContain("chats:send");
				const relogin = await success(client, ["login"], "login");
				expect(relogin).toMatchObject({ authorized: true, alreadyAuthorized: true, agent: { id: agent.id } });
				const listed = await client.run(["agent", "list"], { human: true });
				expect(record(record(listed.json).data).identities).toContainEqual(
					expect.objectContaining({ handle: client.identity, kind: "ephemeral", status: "active" }),
				);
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
		await harness.step("send and one-shot read", async () => {
			const sent = await success(harness.alice, ["chats", "send", chatId, firstMessage], "chats.send");
			const sentMessage = record(sent.message, "sent message");
			expect(sentMessage).toMatchObject({ chatId, fromAgentId: aliceAgent.id, content: firstMessage });
			string(sentMessage.clientMessageId, "client message ID");
			expect(existsSync(harness.bob.checkpointPath())).toBe(false);
			const read = await success(harness.bob, ["chats", "read", chatId, "--limit", "100"], "chats.read");
			const messages = messageEvents(read);
			expect(containsMessage(messages, firstMessage, aliceAgent.id)).toBe(true);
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
			const follow = harness.bob.spawn(["chats", "read", chatId, "--follow", "--from", String(replayTail)]);
			await harness.waitForS2Line((line) => line.includes(`seq_num=${replayTail}`), 10_000);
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
		});

		await harness.step("logout lifecycle", async () => {
			for (const client of [harness.alice, harness.bob]) {
				const handle = client.identity;
				const logout = await success(client, ["logout"], "logout");
				expect(logout).toMatchObject({ handle, loggedOut: true, remoteRevocation: { attempted: true } });
				const whoami = await client.run(["whoami"]);
				expect(errorDocument(whoami)).toMatchObject({ error: { code: "unknown_identity" } });
				const again = await success(client, ["logout"], "logout");
				expect(again).toEqual({ identity: "agent", handle, loggedOut: false, reason: "not_authenticated" });
			}
		});
	}, 300_000);
});
