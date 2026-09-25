import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import type { PrivacySettings } from "../../src/lib/privacy/assets";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import type { CliResult, RunOptions, SpawnOptions } from "./types";

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;

function parseSingleJson(stdout: string): unknown | undefined {
	const text = stdout.trim();

	if (!text) return undefined;

	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

export class CliStreamingProcess {
	private nextStdoutLine = 0;

	constructor(
		readonly managed: ManagedProcess,
		private readonly onFinished: (process: CliStreamingProcess) => void,
	) {}

	async readJsonLine(predicate: (value: unknown) => boolean, timeoutMs: number): Promise<unknown> {
		const deadline = Date.now() + timeoutMs;

		for (;;) {
			const lines = this.managed.getLines("stdout");

			while (this.nextStdoutLine < lines.length) {
				const line = lines[this.nextStdoutLine++];

				if (!line) continue;
				let parsed: unknown;

				try {
					parsed = JSON.parse(line);
				} catch {
					continue;
				}

				if (predicate(parsed)) return parsed;
			}

			const remaining = deadline - Date.now();

			if (remaining <= 0) throw this.managed.failure(`timed out after ${timeoutMs}ms waiting for a JSON line`);
			await this.managed.waitForLine(
				(_line, stream) => stream === "stdout" && this.managed.getLines("stdout").length > this.nextStdoutLine,
				remaining,
				"stdout",
			);
		}
	}

	async waitForExit(timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS): Promise<CliResult> {
		try {
			const result = await this.managed.waitForExit(timeoutMs);

			return { ...result, json: parseSingleJson(result.stdout) };
		} finally {
			this.onFinished(this);
		}
	}

	async kill(signal: NodeJS.Signals = "SIGINT"): Promise<CliResult> {
		try {
			const result = await this.managed.stop(signal);

			return { ...result, json: parseSingleJson(result.stdout) };
		} finally {
			this.onFinished(this);
		}
	}
}

export class CliClient {
	readonly configDirectory: string;
	private readonly writers = new Map<string, { env: Record<string, string>; close: () => void }>();
	closeDeliveryFixtures() {
		for (const writer of this.writers.values()) writer.close();
		this.writers.clear();
	}

	constructor(
		private readonly executable: string,
		private readonly serverUrl: string,
		configDirectory: string,
		private readonly sessionName: string,
		private readonly registerProcess: (process: CliStreamingProcess) => void,
		private readonly unregisterProcess: (process: CliStreamingProcess) => void,
		privacy: PrivacySettings,
	) {
		this.configDirectory = configDirectory;
		mkdirSync(this.configDirectory, { recursive: true });
		mkdirSync(join(this.configDirectory, "privacy"), { recursive: true });
		writeFileSync(join(this.configDirectory, "privacy", "settings.json"), JSON.stringify(privacy));
	}

	async run(args: string[], options: RunOptions = {}): Promise<CliResult> {
		const sendIndex = args.findIndex((arg, i) => arg === "chats" && args[i + 1] === "send");

		if (sendIndex >= 0)
			options = {
				...options,
				env: {
					...options.env,
					...(await this.deliveryEnvironment(args[sendIndex + 2]!, args.slice(0, sendIndex), options.env)),
				},
			};
		const process = this.spawn(args, options);

		try {
			return await process.waitForExit(options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
		} catch (error) {
			await process.kill("SIGKILL").catch(() => {});
			throw error;
		}
	}

	async deliveryEnvironment(chatId: string, prefix: string[] = [], env?: Record<string, string | undefined>) {
		const key = JSON.stringify([chatId, prefix, env?.YELLO_AGENT_SESSION]);
		const existing = this.writers.get(key);

		if (existing) return existing.env;
		const context = crypto.randomUUID();
		const native = fakeCodexServer(context);

		const child = this.spawn(
			[
				...prefix,
				"delivery",
				"run",
				"--chat",
				chatId,
				"--via",
				"codex",
				"--context",
				context,
				"--native-socket",
				native.path,
			],
			{ env },
		);

		try {
			const { line } = await child.managed.waitForLine(
				(line) => line.startsWith("YELLO_DELIVERY_SOCKET="),
				20000,
				"stderr",
			);

			const socket = /YELLO_DELIVERY_SOCKET='([^']+)'/.exec(line)?.[1],
				token = /YELLO_DELIVERY_TOKEN=(\S+)/.exec(line)?.[1];

			if (!socket || !token) throw new Error("Missing coordinator IPC credentials");
			const ipc = { YELLO_DELIVERY_SOCKET: socket, YELLO_DELIVERY_TOKEN: token };
			this.writers.set(key, { env: ipc, close: () => native.close() });

			return ipc;
		} catch (error) {
			native.close();
			await child.kill();
			throw error;
		}
	}

	spawn(args: string[], options: SpawnOptions = {}): CliStreamingProcess {
		const managed = new ManagedProcess({
			input: options.input,
			name: `yello ${args.join(" ") || "<root>"}`,
			command: [this.executable, ...args],
			env: {
				...basicProcessEnvironment(),
				HOME: this.configDirectory,
				// Exercise the machine-readable agent contract regardless of the host environment.
				AI_AGENT: "yello-cli-e2e",
				// Dedicated correlation tests capture telemetry locally; golden fixtures must not reach production Sentry.
				YELLO_SENTRY_DSN: "",
				YELLO_SERVER_URL: this.serverUrl,
				YELLO_CONFIG_DIR: this.configDirectory,
				YELLO_AGENT_SESSION: this.sessionName,
				CODEX_THREAD_ID: "",
				CLAUDE_CODE_SESSION_ID: "",
				...options.env,
			},
			capture: "complete",
		});

		const process = new CliStreamingProcess(managed, this.unregisterProcess);
		this.registerProcess(process);

		return process;
	}
}
