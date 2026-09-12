import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CodexAdapter } from "../src/lib/delivery/codex";
import { RpcMessage, Thread } from "../src/lib/delivery/codex-protocol";
import { exerciseRealCodexDelivery } from "./support/real-codex-delivery";

const liveTest = process.env.YELLO_RUN_CODEX_E2E === "1" ? test : test.skip;

const ResponseInput = z.object({ input: z.array(z.record(z.string(), z.unknown())) });

async function until(ready: () => boolean, signal: AbortSignal) {
	while (!ready()) {
		signal.throwIfAborted();
		await Bun.sleep(20);
	}
}

/** Real app-server; a local Responses endpoint supplies deterministic model output. */
liveTest(
	"Codex accepts standalone tool output while idle and queues it into an active turn",
	async () => {
		const executable = Bun.which(process.env.YELLO_CODEX_BINARY ?? "codex");

		if (!executable) throw new Error("Install Codex or set YELLO_CODEX_BINARY before running the native host test.");
		const directory = mkdtempSync("/tmp/yello-codex-native-");
		const home = join(directory, "config");
		const cwd = join(directory, "project");
		mkdirSync(home);
		mkdirSync(cwd);
		const path = join(directory, "app.sock");
		const signal = AbortSignal.timeout(20000);
		const releaseModel = Promise.withResolvers<void>();
		const requests: z.infer<typeof ResponseInput>[] = [];

		const model = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				requests.push(ResponseInput.parse(await request.json()));

				// Complete the UI's seed turn; hold the next response while Yello appends active-turn output.
				if (requests.length > 1) await releaseModel.promise;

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
					{
						headers: { "content-type": "text/event-stream" },
					},
				);
			},
		});

		const child = Bun.spawn(
			[
				executable,
				"app-server",
				"--listen",
				`unix://${path}`,
				"-c",
				'model_provider="yello_compat"',
				"-c",
				'model="gpt-test"',
				"-c",
				'model_providers.yello_compat.name="Yello compatibility test"',
				"-c",
				`model_providers.yello_compat.base_url="http://127.0.0.1:${model.port}"`,
				"-c",
				'model_providers.yello_compat.wire_api="responses"',
				"-c",
				"model_providers.yello_compat.requires_openai_auth=false",
				"-c",
				"analytics.enabled=false",
			],
			{
				cwd,
				env: { PATH: process.env.PATH, HOME: process.env.HOME, CODEX_HOME: home, TERM: "dumb" },
				stdout: "ignore",
				stderr: "pipe",
			},
		);

		const stderr = new Response(child.stderr).text();
		let socket: WebSocket | undefined;
		let adapter: CodexAdapter | undefined;
		const messages: z.infer<typeof RpcMessage>[] = [];
		const pending = new Map<number, (value: z.infer<typeof RpcMessage>) => void>();
		let sequence = 0;

		try {
			await until(() => existsSync(path), signal);
			// The host does not negotiate compression; mirror the production Unix transport.
			socket = new (WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket)(
				`ws+unix://${path}`,
				{ perMessageDeflate: false },
			);
			const client = socket;
			client.addEventListener("message", ({ data }) => {
				const message = RpcMessage.parse(JSON.parse(String(data)));

				if (typeof message.id === "number") pending.get(message.id)?.(message);
				else messages.push(message);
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

					if (response?.error) throw new Error(JSON.stringify(response.error));

					return response?.result;
				} finally {
					pending.delete(id);
				}
			};

			await rpc("initialize", {
				clientInfo: { name: "yello_compat_test", version: "1" },
				capabilities: { experimentalApi: true },
			});
			client.send(JSON.stringify({ method: "initialized" }));

			const { thread } = z
				.object({ thread: Thread })
				.parse(await rpc("thread/start", { cwd, approvalPolicy: "never", sandbox: "read-only" }));

			// Model the native UI's first turn so its new thread is persisted and listed.
			await rpc("turn/start", {
				threadId: thread.id,
				input: [{ type: "text", text: "Initialize the local protocol test.", text_elements: [] }],
			});
			await until(() => messages.some(({ method }) => method === "turn/completed"), signal);
			adapter = CodexAdapter.forSocket(thread.id, path);

			const presentation = {
				kind: "message" as const,
				content: "YELLO_IDLE_PROBE",
				receiverId: "test",
				batchId: "test",
				chatId: "test",
				receipt: "test",
				peerId: "test",
				messages: [],
				ack: "yello delivery ack",
			};

			const idle = await adapter.submit(presentation, { signal });
			expect(idle).toMatchObject({ kind: "success" });
			await until(() => requests.length === 2, signal);
			const active = await adapter.submit({ ...presentation, content: "YELLO_ACTIVE_PROBE" }, { signal });
			expect(active).toEqual(idle);
			releaseModel.resolve();
			await until(() => messages.filter(({ method }) => method === "turn/completed").length === 2, signal);

			for (const content of ["YELLO_IDLE_PROBE", "YELLO_ACTIVE_PROBE"]) {
				expect(
					requests.some(({ input }) =>
						input.some(
							(item) =>
								item.type === "function_call_output" && item.name === "yello_events" && item.output === content,
						),
					),
				).toBe(true);
			}

			if (process.env.YELLO_RUN_CLI_E2E === "1") {
				await adapter.close();
				await exerciseRealCodexDelivery(thread.id, path, () =>
					requests.flatMap(({ input }) =>
						input
							.filter((item) => item.type === "function_call_output" && item.name === "yello_events")
							.map((item) => String(item.output)),
					),
				);
			}
		} finally {
			releaseModel.resolve();
			await adapter?.close();
			socket?.close();
			// This isolated host owns no user work; don't wait for background services to drain.
			child.kill("SIGKILL");
			await child.exited;
			model.stop(true);
			await stderr;
			rmSync(directory, { recursive: true, force: true });
		}
	},
	process.env.YELLO_RUN_CLI_E2E === "1" ? 180000 : 30000,
);
