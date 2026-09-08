import { expect } from "bun:test";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { RUNTIME_TEST_POLL_MS, RUNTIME_TEST_STREAM_ATTEMPTS, RUNTIME_TEST_TIMEOUT_MS } from "../constants";
import { fakeYelloApi } from "./fake-yello-api";
import { chatId, generation, identityId, runtimeId, selected } from "./journal";
import { lifecycleFixture } from "./lifecycle";
import { controlledStream, wire } from "./stream-scenarios";

export const entry = resolve(import.meta.dir, "../../../index.ts");
export async function until(check: () => boolean, timeoutMs = RUNTIME_TEST_TIMEOUT_MS) {
	const deadline = performance.now() + timeoutMs;
	while (!check() && performance.now() < deadline) await Bun.sleep(RUNTIME_TEST_POLL_MS);
	expect(check()).toBe(true);
}
export async function runtimeFixture(harness: "codex" | "claude", socketPath: string | null = null) {
	const f = lifecycleFixture(`${harness}:one`);
	const api = await fakeYelloApi(f.configDir, identityId, runtimeId);
	const streams: ReturnType<typeof controlledStream>[] = [];
	for (let i = 0; i < RUNTIME_TEST_STREAM_ATTEMPTS; i++)
		api.responses.push((request) => {
			const position = request.checkpoints.find((source) => source.chatId === chatId)?.position ?? "0";
			const stream = controlledStream(
				wire([
					{ type: "hello", identityId, runtimeId },
					{ type: "source", source: { chatId, generation, position } },
					{ type: "initialized" },
				]),
			);
			streams.push(stream);
			return stream.response;
		});
	const receiver = selected(f.journal, `${harness}:one`, {
		serverUrl: api.serverUrl,
		endpoint: harness === "codex" ? { harness, threadId: "one", socketPath } : { harness, sessionId: "one" },
	});
	const env = {
		PATH: process.env.PATH ?? "",
		YELLO_CONFIG_DIR: f.configDir,
		YELLO_SERVER_URL: "https://wrong-origin.test",
		CODEX_HOME: `${f.configDir}/codex`,
		CLAUDE_CODE_SESSION_ID: "stale-environment",
	};
	return { ...f, api, streams, receiver, env };
}

const ChannelNotice = z.object({ content: z.string(), meta: z.record(z.string(), z.unknown()) });
export async function connectChannel(env: Record<string, string>, preload?: string) {
	const client = new Client({ name: "claude-fixture", version: "1" });
	const events: Array<z.infer<typeof ChannelNotice>> = [];
	client.fallbackNotificationHandler = async (notification) => {
		if (notification.method === "notifications/claude/channel") events.push(ChannelNotice.parse(notification.params));
	};
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [...(preload ? ["--preload", preload] : []), entry, "hook", "channel"],
		env,
		stderr: "pipe",
	});
	let stderr = "";
	transport.stderr?.on("data", (chunk) => {
		stderr += String(chunk);
	});
	await client.connect(transport);
	return { client, transport, events, stderr: () => stderr };
}
