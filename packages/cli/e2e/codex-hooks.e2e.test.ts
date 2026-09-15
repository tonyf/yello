import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "../src/lib/agent-storage";
import { RpcMessage } from "../src/lib/delivery/codex-protocol";
import { fakeCodexServer } from "../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../src/lib/hooks/registration";
import { CliE2EHarness } from "./support/harness";

const liveTest = process.env.YELLO_RUN_CODEX_E2E === "1" && process.env.YELLO_RUN_CLI_E2E === "1" ? test : test.skip;

const plugin = resolve(import.meta.dir, "../skill");

const HooksList = z.object({
	data: z.array(z.object({ hooks: z.array(z.object({ key: z.string(), currentHash: z.string() })) })),
});

const ResponseInput = z.object({ input: z.array(z.record(z.string(), z.unknown())) });

async function until(ready: () => boolean | Promise<boolean>, signal: AbortSignal, label: string) {
	while (!(await ready())) {
		if (signal.aborted) throw new Error(`Timed out: ${label}`);
		await Bun.sleep(50);
	}
}

function env(id: string) {
	return { CODEX_THREAD_ID: id, CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
}

/** A stdio app server, driven the way the desktop app drives it: newline-delimited JSON-RPC, no socket. */
function stdioRpc(stdin: Bun.FileSink, stdout: ReadableStream<Uint8Array>, signal: AbortSignal) {
	const notifications: z.infer<typeof RpcMessage>[] = [];
	const pending = new Map<number, (value: z.infer<typeof RpcMessage>) => void>();
	let sequence = 0;

	void (async () => {
		let buffered = "";

		for await (const chunk of stdout) {
			buffered += new TextDecoder().decode(chunk);
			const lines = buffered.split("\n");
			buffered = lines.pop() ?? "";

			for (const line of lines) {
				if (!line.trim()) continue;
				const message = RpcMessage.parse(JSON.parse(line));

				if (typeof message.id === "number" && message.method === undefined) pending.get(message.id)?.(message);
				else notifications.push(message);
			}
		}
	})();

	const send = (message: unknown) => {
		stdin.write(`${JSON.stringify(message)}\n`);
		stdin.flush();
	};

	const rpc = async (method: string, params: unknown) => {
		const id = ++sequence;
		let response: z.infer<typeof RpcMessage> | undefined;
		pending.set(id, (value) => {
			response = value;
		});

		try {
			send({ id, method, params });
			await until(() => response !== undefined, signal, method);

			if (response?.error) throw new Error(`${method}: ${JSON.stringify(response.error)}`);

			return response?.result;
		} finally {
			pending.delete(id);
		}
	};

	return { rpc, send, notifications };
}

/** Real Codex over stdio, the real Yello server, and the plugin's turn hooks carrying a peer's message. */
liveTest(
	"Codex hooks deliver a peer message into a stdio-hosted thread at turn boundaries",
	// The host install, real server exchange, and both hook boundaries share one fixture scope.
	// oxlint-disable-next-line complexity/complexity
	async () => {
		const executable = Bun.which(process.env.YELLO_CODEX_BINARY ?? "codex");

		if (!executable) throw new Error("Install Codex or set YELLO_CODEX_BINARY before running the hooks test.");
		const harness = await CliE2EHarness.start();
		const signal = AbortSignal.timeout(240000);
		// macOS Unix socket paths are short, so the isolated home lives directly under /tmp.
		const root = `/tmp/yello-codex-hooks-${crypto.randomUUID().slice(0, 8)}`;
		const home = join(root, "home");
		const cwd = join(root, "project");

		for (const directory of [home, cwd]) mkdirSync(directory, { recursive: true, mode: 0o700 });
		const config = harness.alice.configDirectory;
		const wrapper = join(root, "yello");
		writeFileSync(
			wrapper,
			`#!/bin/sh\nexec ${process.execPath} --no-env-file ${resolve(import.meta.dir, "../src/index.ts")} "$@"\n`,
			{ mode: 0o755 },
		);
		const requests: z.infer<typeof ResponseInput>[] = [];

		const model = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				requests.push(ResponseInput.parse(await request.json()));

				const item = {
					id: `msg_${crypto.randomUUID()}`,
					type: "message",
					role: "assistant",
					status: "completed",
					content: [{ type: "output_text", text: "Received.", annotations: [] }],
				};

				const response = {
					id: `resp_${crypto.randomUUID()}`,
					object: "response",
					status: "completed",
					output: [item],
					usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
				};

				const events = [
					{ type: "response.output_item.done", output_index: 0, item },
					{ type: "response.completed", response },
				];

				return new Response(
					events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
					{ headers: { "content-type": "text/event-stream" } },
				);
			},
		});

		writeFileSync(
			join(home, "config.toml"),
			[
				'model_provider = "probe"',
				'model = "gpt-test"',
				"[model_providers.probe]",
				'name = "probe"',
				`base_url = "http://127.0.0.1:${model.port}"`,
				'wire_api = "responses"',
				"requires_openai_auth = false",
				"[analytics]",
				"enabled = false",
				`[projects.${JSON.stringify(cwd)}]`,
				'trust_level = "trusted"',
				"",
			].join("\n"),
		);

		const hostEnv = {
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			TERM: "dumb",
			CODEX_HOME: home,
			YELLO_SERVER_URL: harness.serverOrigin,
			YELLO_CONFIG_DIR: config,
			YELLO_BIN: wrapper,
			YELLO_SENTRY_DSN: "",
		};

		const marketplace = join(root, "marketplace");
		mkdirSync(join(marketplace, ".agents", "plugins"), { recursive: true });
		cpSync(plugin, join(marketplace, "plugin"), { recursive: true });
		writeFileSync(
			join(marketplace, ".agents", "plugins", "marketplace.json"),
			JSON.stringify({
				name: "yello",
				interface: { displayName: "Yello" },
				plugins: [{ name: "yello", source: { source: "local", path: "./plugin" } }],
			}),
		);

		for (const args of [
			["plugin", "marketplace", "add", marketplace, "--json"],
			["plugin", "add", "yello@yello", "--json"],
		]) {
			const child = Bun.spawn([executable, ...args], {
				cwd,
				env: hostEnv,
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
			});

			const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);

			expect(exitCode, stderr).toBe(0);
		}

		const storage = new FileAgentStorage(join(config, "state.json"));
		const peerId = `codex-hooks-peer-${harness.runId}`;
		const peer = fakeCodexServer(peerId);

		const cli = async (args: string[], id: string, input?: string) => {
			const result = await harness.alice.spawn(args, { env: env(id), input }).waitForExit();
			expect(result.exitCode, result.stderr).toBe(0);

			return result;
		};

		const data = async (args: string[], id: string) =>
			z.object({ data: z.record(z.string(), z.unknown()) }).parse((await cli(args, id)).json).data;

		const server = Bun.spawn([executable, "app-server"], {
			cwd,
			env: hostEnv,
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});

		const serverLog = new Response(server.stderr).text();
		const { rpc, send, notifications } = stdioRpc(server.stdin, server.stdout, signal);
		let threadId: string | undefined;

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

			await rpc("initialize", {
				clientInfo: { name: "yello_hooks_test", version: "1" },
				capabilities: { experimentalApi: true },
			});
			send({ method: "initialized" });
			// Codex skips plugin hooks until reviewed; this is the same write the /hooks review makes.
			const hooks = HooksList.parse(await rpc("hooks/list", { cwd })).data.flatMap((entry) => entry.hooks);
			const yello = hooks.filter((hook) => hook.key.startsWith("yello@yello:"));
			expect(yello.map((hook) => hook.key.split(":")[2]).sort()).toEqual([
				"session_end",
				"session_start",
				"stop",
				"user_prompt_submit",
			]);
			await rpc("config/batchWrite", {
				edits: [
					{
						keyPath: "hooks.state",
						value: Object.fromEntries(yello.map((hook) => [hook.key, { trusted_hash: hook.currentHash }])),
						mergeStrategy: "upsert",
					},
				],
				filePath: null,
				expectedVersion: null,
				reloadUserConfig: true,
			});

			const { thread } = z
				.object({ thread: z.object({ id: z.string() }) })
				.parse(await rpc("thread/start", { cwd, approvalPolicy: "never", sandbox: "read-only" }));

			threadId = thread.id;
			const completed = () => notifications.filter(({ method }) => method === "turn/completed").length;

			const turn = async (text: string) => {
				const before = completed();
				await rpc("turn/start", { threadId: thread.id, input: [{ type: "text", text, text_elements: [] }] });
				await until(() => completed() > before, signal, `turn "${text}"`);
			};

			await turn("Initialize the hooks test.");

			const startup = notifications
				.filter(({ method }) => method === "hook/completed")
				.map((message) => JSON.stringify(message.params))
				.join("\n");

			expect(startup).toContain("Yello session context.");
			expect(startup).toContain("Codex hooks as a fallback");
			const modelContext = JSON.stringify(requests[0]);
			expect(modelContext).toContain("Yello session context.");
			expect(modelContext).not.toMatch(
				/Codex hooks as a fallback|No folder sharing default|Its registered native connector is initializing/,
			);
			const key = `codex:${thread.id}`;
			const attachment = storage.getNativeAttachment(key);

			if (!attachment) throw new Error("The hook did not save a native attachment.");
			expect(readRegistration(attachment.connection.registration).nativeSocket).toBeUndefined();

			// The peer is another ephemeral identity of the same owner, attached through the socket transport.
			await cli(
				["hooks", "session-start", "--via", "codex", "--native-socket", peer.path],
				peerId,
				JSON.stringify({ hook_event_name: "SessionStart", session_id: peerId, cwd: harness.temporaryRoot }),
			);

			let lastStatus: unknown;

			const state = async (chat?: string) => {
				lastStatus = await data(["delivery", "status", ...(chat ? ["--chat", chat] : [])], thread.id);

				return z
					.object({
						transport: z.string().optional(),
						connection: z.string().optional(),
						chats: z.array(z.object({ state: z.string() })),
					})
					.parse(lastStatus);
			};

			try {
				await until(
					async () => {
						const current = await state();

						return current.transport === "hooks" && current.connection === "ready";
					},
					signal,
					"receiver manager ready",
				);
			} catch (error) {
				throw new Error(`${String(error)}\nlast status: ${JSON.stringify(lastStatus)}`);
			}

			const chat = String((await data(["chats", "create", attachment.identity.handle], peerId)).id);

			const deliver = async (marker: string, prompt: string) => {
				await cli(["chats", "send", chat, marker], peerId);
				await until(
					async () => (await state(chat)).chats[0]?.state === "awaiting_hook",
					signal,
					`${marker} sealed and deferred`,
				);
				expect(JSON.stringify(requests)).not.toContain(marker);
				await turn(prompt);
				await until(() => JSON.stringify(requests).includes(marker), signal, `${marker} reached the model`);
			};

			// Stop: the batch becomes the continuation prompt of the finished turn.
			const first = `YELLO_HOOK_STOP_${harness.runId}`;
			await deliver(first, "Second turn.");

			const presented = requests
				.flatMap(({ input }) => input)
				.map((item) => JSON.stringify(item))
				.find((item) => item.includes(first));

			// Codex 0.154 renders the Stop continuation as a developer message; either role proves the prompt.
			expect(presented).toMatch(/"role":"(user|developer)"/);
			const content = JSON.parse(presented ?? "{}") as { content?: Array<{ text?: string }> };
			const text = content.content?.map((part) => part.text ?? "").join("") ?? "";
			const envelope = z.object({ chatId: z.string(), batchId: z.string() }).parse(JSON.parse(text.split("\n")[1]!));
			const receipt = /--receipt (\S+)/.exec(text)?.[1];

			if (!receipt) throw new Error("Missing native receipt");

			expect(envelope.chatId).toBe(chat);
			const args = ["--chat", chat, "--batch", envelope.batchId, "--receipt", receipt];
			await cli(["delivery", "read", ...args], thread.id);
			await cli(["delivery", "ack", ...args, "--reply", "Acknowledged over hooks."], thread.id);
			await until(async () => (await state(chat)).chats[0]?.state === "ready", signal, "batch acknowledged");

			// UserPromptSubmit: the next batch rides along with the user's own prompt as context.
			const second = `YELLO_HOOK_PROMPT_${harness.runId}`;
			await deliver(second, "Third turn.");
			const prompted = requests.findIndex(({ input }) => JSON.stringify(input).includes(second));
			expect(requests[prompted]?.input.some((item) => JSON.stringify(item).includes("Third turn."))).toBe(true);

			// Archiving ends the session, which closes the connector through SessionEnd.
			await rpc("thread/archive", { threadId: thread.id });
			await until(() => !existsSync(attachment.connection.registration), signal, "SessionEnd closed the connector");
		} finally {
			const path = storage.getNativeAttachment(`codex:${peerId}`)?.connection.registration;

			if (path && existsSync(path)) await closeRegistration(readRegistration(path)).catch(() => {});

			if (threadId) {
				const own = storage.getNativeAttachment(`codex:${threadId}`)?.connection.registration;

				if (own && existsSync(own)) await closeRegistration(readRegistration(own)).catch(() => {});
			}

			server.kill("SIGKILL");
			await server.exited;
			await serverLog;
			model.stop(true);
			peer.close();
			await harness.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	300000,
);
