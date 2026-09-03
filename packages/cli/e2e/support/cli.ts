import { mkdirSync } from "node:fs";
import { join } from "node:path";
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
	/** Handle prepended as `--as` to every spawned command once the client has an identity. */
	identity: string | null = null;

	constructor(
		private readonly executable: string,
		private readonly serverUrl: string,
		configDirectory: string,
		private readonly registerProcess: (process: CliStreamingProcess) => void,
		private readonly unregisterProcess: (process: CliStreamingProcess) => void,
	) {
		this.configDirectory = configDirectory;
		mkdirSync(this.configDirectory, { recursive: true });
	}

	actAs(handle: string | null): void {
		this.identity = handle;
	}

	async run(args: string[], options: RunOptions = {}): Promise<CliResult> {
		const process = this.spawn(args, options);
		try {
			return await process.waitForExit(options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
		} catch (error) {
			await process.kill("SIGKILL").catch(() => {});
			throw error;
		}
	}

	spawn(args: string[], options: SpawnOptions = {}): CliStreamingProcess {
		const identity = this.identity && !options.human ? ["--as", this.identity] : [];
		const managed = new ManagedProcess({
			name: `yello ${[...identity, ...args].join(" ") || "<root>"}`,
			command: [this.executable, ...identity, ...args],
			env: {
				...basicProcessEnvironment(),
				// Exercise the machine-readable agent contract regardless of the host environment.
				AI_AGENT: "yello-cli-e2e",
				YELLO_SERVER_URL: this.serverUrl,
				YELLO_CONFIG_DIR: this.configDirectory,
				...options.env,
			},
			capture: "complete",
		});
		const process = new CliStreamingProcess(managed, this.unregisterProcess);
		this.registerProcess(process);
		return process;
	}

	checkpointPath(): string {
		return join(this.configDirectory, "chat-offsets.json");
	}
}
