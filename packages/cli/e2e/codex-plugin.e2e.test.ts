import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "../src/lib/agent-storage";
import { RpcMessage } from "../src/lib/delivery/codex-protocol";
import { provisioningServer } from "../src/lib/hooks/fixtures/provisioning-server";
import { closeRegistration, readRegistration, verifyRegistration } from "../src/lib/hooks/registration";
import { FileHumanCredentialStorage } from "../src/lib/human-auth-storage";

const liveTest = process.env.YELLO_RUN_CODEX_E2E === "1" ? test : test.skip;

const plugin = resolve(import.meta.dir, "../skill");

const HooksList = z.object({
	data: z.array(
		z.object({ hooks: z.array(z.object({ key: z.string(), currentHash: z.string(), trustStatus: z.string() })) }),
	),
});

async function until(ready: () => boolean, signal: AbortSignal) {
	while (!ready()) {
		signal.throwIfAborted();
		await Bun.sleep(50);
	}
}

/** Real Codex: the repository marketplace, the packaged plugin hook, and the default control socket. */
liveTest(
	"the Codex plugin hook attaches a thread through the default app-server control socket",
	// Keep the host install, trust write, turn, and attachment checks in one fixture scope.
	// oxlint-disable-next-line complexity/complexity
	async () => {
		const executable = Bun.which(process.env.YELLO_CODEX_BINARY ?? "codex");

		if (!executable) throw new Error("Install Codex or set YELLO_CODEX_BINARY before running the plugin test.");
		// macOS Unix socket paths are short, so the isolated home lives directly under /tmp.
		const root = `/tmp/yello-codex-plugin-${crypto.randomUUID().slice(0, 8)}`;
		const home = join(root, "home");
		const cwd = join(root, "project");
		const config = join(root, "yello");

		for (const directory of [home, cwd, config]) mkdirSync(directory, { recursive: true, mode: 0o700 });
		const signal = AbortSignal.timeout(90000);
		const api = provisioningServer();
		new FileHumanCredentialStorage(join(config, "state.json")).set(api.origin, {
			accessToken: "test-only-human",
			tokenType: "Bearer",
			expiresAt: new Date(Date.now() + 3600000).toISOString(),
		});
		// The plugin wrapper runs this checkout instead of an installed release.
		const wrapper = join(config, "yello");
		writeFileSync(
			wrapper,
			`#!/bin/sh\nexec ${process.execPath} --no-env-file ${resolve(import.meta.dir, "../src/index.ts")} "$@"\n`,
			{ mode: 0o755 },
		);

		const toolResults: unknown[] = [];
		const modelTools = new Set<string>();

		const model = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				const body = z
					.object({
						tools: z.array(z.object({ name: z.string().optional() }).passthrough()).optional(),
						input: z
							.array(
								z
									.object({ type: z.string(), call_id: z.string().optional(), output: z.unknown().optional() })
									.passthrough(),
							)
							.optional(),
					})
					.parse(await request.json());

				for (const tool of body.tools ?? []) {
					if (tool.name) modelTools.add(tool.name);
					const nested = z.array(z.object({ name: z.string() })).safeParse(tool.tools);

					if (nested.success) for (const child of nested.data) modelTools.add(`${tool.name}.${child.name}`);
				}

				const result = body.input
					?.slice()
					.reverse()
					.find((item) => item.type === "function_call_output" && item.call_id === "call_yello_mcp_probe");

				if (result) toolResults.push(result.output);
				const contextTool = [...modelTools].find((name) => name.endsWith("get_context"));

				const item =
					!result && contextTool
						? {
								id: `fc_${crypto.randomUUID()}`,
								type: "function_call",
								call_id: "call_yello_mcp_probe",
								name: contextTool.split(".").pop(),
								namespace: contextTool.includes(".") ? contextTool.split(".")[0] : undefined,
								arguments: "{}",
								status: "completed",
							}
						: {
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

		const env = {
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			TERM: "dumb",
			CODEX_HOME: home,
			YELLO_SERVER_URL: api.origin,
			YELLO_CONFIG_DIR: config,
			YELLO_BIN: wrapper,
			YELLO_SENTRY_DSN: "",
		};

		// A throwaway marketplace lists the packaged plugin, as the public mirror does.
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
			const child = Bun.spawn([executable, ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
			const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
			expect(exitCode, stderr).toBe(0);
		}

		const socketPath = join(home, "app-server-control", "app-server-control.sock");

		const server = Bun.spawn([executable, "app-server", "--listen", "unix://"], {
			cwd,
			env,
			stdout: "ignore",
			stderr: "pipe",
		});

		const serverLog = new Response(server.stderr).text();
		const storage = new FileAgentStorage(join(config, "state.json"));
		let socket: WebSocket | undefined;
		const notifications: z.infer<typeof RpcMessage>[] = [];
		const pending = new Map<number, (value: z.infer<typeof RpcMessage>) => void>();
		let sequence = 0;
		let registration: ReturnType<typeof readRegistration> | undefined;

		try {
			await until(() => existsSync(socketPath), signal);
			socket = new (WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket)(
				`ws+unix://${socketPath}`,
				{ perMessageDeflate: false },
			);
			const client = socket;
			client.addEventListener("message", ({ data }) => {
				const message = RpcMessage.parse(JSON.parse(String(data)));

				if (typeof message.id === "number" && message.method === undefined) pending.get(message.id)?.(message);
				else notifications.push(message);
			});
			await until(() => client.readyState === WebSocket.OPEN, signal);

			const rpc = async (method: string, params: unknown) => {
				const id = ++sequence;
				let response: z.infer<typeof RpcMessage> | undefined;
				pending.set(id, (value) => {
					response = value;
				});

				try {
					client.send(JSON.stringify({ id, method, params }));
					await until(() => response !== undefined, signal);

					if (response?.error) throw new Error(`${method}: ${JSON.stringify(response.error)}`);

					return response?.result;
				} finally {
					pending.delete(id);
				}
			};

			await rpc("initialize", {
				clientInfo: { name: "yello_plugin_test", version: "1" },
				capabilities: { experimentalApi: true },
			});
			client.send(JSON.stringify({ method: "initialized" }));
			// Codex skips plugin hooks until reviewed; this is the same write the TUI's /hooks review makes.
			const hooks = HooksList.parse(await rpc("hooks/list", { cwd })).data.flatMap((entry) => entry.hooks);
			const yello = hooks.filter((hook) => hook.key.startsWith("yello@yello:"));
			expect(yello.map((hook) => hook.key).sort()).toEqual([
				"yello@yello:hooks/codex.json:session_end:0:0",
				"yello@yello:hooks/codex.json:session_start:0:0",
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

			const { turn } = z.object({ turn: z.object({ id: z.string() }) }).parse(
				await rpc("turn/start", {
					threadId: thread.id,
					input: [{ type: "text", text: "Initialize the plugin test.", text_elements: [] }],
				}),
			);

			await until(
				() =>
					notifications.some(
						({ method, params }) =>
							method === "turn/completed" && (params as { turn: { id: string } }).turn.id === turn.id,
					),
				signal,
			);
			expect(
				[...modelTools].some((name) => name.endsWith("get_context")),
				JSON.stringify({ names: [...modelTools] }),
			).toBe(true);
			expect(toolResults.length).toBeGreaterThan(0);
			const renderedTools = JSON.stringify(toolResults);
			expect(renderedTools).toContain(`codex:${thread.id}`);
			expect(renderedTools).not.toContain("mcp_context_required");

			const context = notifications
				.filter(({ method }) => method === "hook/completed")
				.map((message) => JSON.stringify(message.params))
				.join("\n");

			expect(context).toContain("Yello session context.");
			expect(context).not.toContain("Yello delivery");
			const key = `codex:${thread.id}`;
			expect(storage.getStartup(key)?.phase).toBe("selected");
			const attachment = storage.getNativeAttachment(key);

			if (!attachment) throw new Error("The hook did not save a native attachment.");
			expect(
				storage.getDeliveryPreference({
					contextKey: key,
					serverUrl: api.origin,
					profileId: attachment.identity.profileId,
				})?.selection,
			).toEqual({ mode: "all" });
			registration = readRegistration(attachment.connection.registration);
			expect(registration.nativeSocket).toBe(socketPath);
			await until(() => existsSync(attachment.connection.registration), signal);
			let state = "pending";

			while (state !== "ready") {
				signal.throwIfAborted();
				state = (await verifyRegistration(registration, key, api.origin)).state;

				if (state !== "ready") await Bun.sleep(200);
			}
		} finally {
			if (registration) await closeRegistration(registration).catch(() => {});
			socket?.close();
			server.kill("SIGKILL");
			await server.exited;
			await serverLog;
			model.stop(true);
			api.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	120000,
);
