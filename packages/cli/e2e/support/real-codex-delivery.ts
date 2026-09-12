import { expect } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../../src/lib/hooks/registration";
import { CliE2EHarness } from "./harness";

async function until(ready: () => boolean | Promise<boolean>, label: string) {
	const deadline = Date.now() + 20000;

	while (!(await ready())) {
		if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`);
		await Bun.sleep(50);
	}
}

function env(id: string) {
	return { CODEX_THREAD_ID: id, CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
}

/** Real Yello API, durable chat storage, CLI connector, and Codex model-input boundary. */
export async function exerciseRealCodexDelivery(threadId: string, socket: string, contents: () => string[]) {
	const harness = await CliE2EHarness.start();
	const peerId = `real-codex-peer-${harness.runId}`;
	const peer = fakeCodexServer(peerId);
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "agent-auth-v2", "state.json"));

	const run = async (args: string[], id: string) => {
		const result = await harness.alice.spawn(args, { env: env(id) }).waitForExit();
		expect(result.exitCode, result.stderr).toBe(0);

		return z.object({ data: z.record(z.string(), z.unknown()) }).parse(result.json).data;
	};

	const hook = async (id: string, nativeSocket: string) => {
		const result = await harness.alice.run(
			["hooks", "session-start", "--via", "codex", "--native-socket", nativeSocket],
			{ input: JSON.stringify({ hook_event_name: "SessionStart", session_id: id, cwd: harness.temporaryRoot }) },
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Yello: ready.");
	};

	const acknowledge = async (content: string) => {
		const batch = z.object({ chatId: z.string(), batchId: z.string() }).parse(JSON.parse(content.split("\n")[1]!));
		const receipt = /--receipt (\S+)/.exec(content)?.[1];

		if (!receipt) throw new Error("Missing native receipt");
		const args = ["--chat", batch.chatId, "--batch", batch.batchId, "--receipt", receipt];
		await run(["delivery", "read", ...args], threadId);
		await run(["delivery", "ack", ...args], threadId);
	};

	try {
		const login = harness.alice.spawn(["login", "--headless"]);

		const event = z
			.object({ data: z.object({ userCode: z.string() }) })
			.parse(
				await login.readJsonLine(
					(value) => z.object({ type: z.literal("login.approval_required") }).safeParse(value).success,
					30000,
				),
			);

		await harness.aliceHuman.approveDevice(event.data.userCode);
		expect((await login.waitForExit()).exitCode).toBe(0);
		await hook(threadId, socket);
		await hook(peerId, peer.path);
		const attachment = storage.getNativeAttachment(`codex:${threadId}`);

		if (!attachment) throw new Error("Missing receiver attachment");
		await until(async () => {
			const result = await harness.alice.spawn(["delivery", "status"], { env: env(threadId) }).waitForExit();

			return result.exitCode === 0;
		}, "receiver manager ready");
		const chat = await run(["chats", "create", attachment.identity.handle], peerId);

		const send = async (marker: string) => {
			await run(["chats", "send", String(chat.id), marker], peerId);
			await until(
				() => contents().some((content) => content.includes(marker)),
				"message reached real Codex model input",
			);
			await acknowledge(contents().find((content) => content.includes(marker))!);
		};

		await send(`YELLO_FULL_IDLE_${harness.runId}`);

		const path = attachment.connection.registration;
		const generation = readRegistration(path).generation;
		const owner = readdirSync(`${path}.lock`)[0];
		const pid = Number(/^owner-(\d+)-/.exec(owner ?? "")?.[1]);

		if (!Number.isInteger(pid) || pid <= 1) throw new Error("Missing connector owner");
		process.kill(pid, "SIGKILL");
		await until(() => {
			try {
				process.kill(pid, 0);

				return false;
			} catch {
				return true;
			}
		}, "connector terminated");
		await hook(threadId, socket);
		expect(readRegistration(path).generation).not.toBe(generation);
		expect(storage.getNativeAttachment(`codex:${threadId}`)?.identity.agentId).toBe(attachment.identity.agentId);
		// Durable writer recovery remains explicit: inspect the stopped writer before fencing it.
		const inspected = await run(["delivery", "inspect", "--chat", String(chat.id)], threadId);
		const writer = z.object({ ownerId: z.string() }).parse(inspected.owner);
		await run(
			[
				"delivery",
				"recover",
				"--chat",
				String(chat.id),
				"--review-owner",
				writer.ownerId,
				"--review-tail",
				String(inspected.tail),
			],
			threadId,
		);
		await send(`YELLO_FULL_RECOVERED_${harness.runId}`);
	} finally {
		for (const id of [threadId, peerId]) {
			const path = storage.getNativeAttachment(`codex:${id}`)?.connection.registration;

			if (path) await closeRegistration(readRegistration(path)).catch(() => {});
		}

		peer.close();
		await harness.stop();
	}
}
