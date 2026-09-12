import type { ProcessResult, ProcessStream } from "./types";

const DEFAULT_LOG_LINES = 500;

const DEFAULT_SHUTDOWN_MS = 10_000;

const BASIC_ENVIRONMENT_KEYS = [
	"HOME",
	"LANG",
	"LC_ALL",
	"NODE_EXTRA_CA_CERTS",
	"PATH",
	"SSL_CERT_FILE",
	"SYSTEMROOT",
	"TMPDIR",
	"TEMP",
	"TMP",
] as const;

export function basicProcessEnvironment(): Record<string, string> {
	return Object.fromEntries(
		BASIC_ENVIRONMENT_KEYS.flatMap((key) => {
			const value = process.env[key];

			return value === undefined ? [] : [[key, value]];
		}),
	);
}

type ManagedProcessOptions = {
	input?: string;
	name: string;
	command: string[];
	cwd?: string;
	env?: Record<string, string | undefined>;
	capture?: "bounded" | "complete";
	maxLines?: number;
};

type StreamState = {
	decoder: TextDecoder;
	partial: string;
	lines: string[];
	raw: string;
};

type LineWaiter = {
	stream: ProcessStream | "either";
	predicate: (line: string, stream: ProcessStream) => boolean;
	resolve: (match: { line: string; stream: ProcessStream }) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
};

function timeoutError(message: string): Error {
	const error = new Error(message);
	error.name = "TimeoutError";

	return error;
}

export class ManagedProcess {
	readonly name: string;
	readonly command: readonly string[];
	readonly pid: number;
	readonly startedAt = new Date();

	private readonly process: ReturnType<typeof Bun.spawn>;
	private readonly capture: "bounded" | "complete";
	private readonly maxLines: number;
	private readonly streams: Record<ProcessStream, StreamState> = {
		stdout: { decoder: new TextDecoder(), partial: "", lines: [], raw: "" },
		stderr: { decoder: new TextDecoder(), partial: "", lines: [], raw: "" },
	};
	private readonly drains: Promise<void>[];
	private readonly waiters = new Set<LineWaiter>();
	private exitCode: number | null = null;
	private readonly exited: Promise<number>;

	constructor(options: ManagedProcessOptions) {
		this.name = options.name;
		this.command = options.command;
		this.capture = options.capture ?? "bounded";
		this.maxLines = options.maxLines ?? DEFAULT_LOG_LINES;
		this.process = Bun.spawn(options.command, {
			cwd: options.cwd,
			env: options.env,
			stdin: options.input === undefined ? "ignore" : new Blob([options.input]),
			stdout: "pipe",
			stderr: "pipe",
		});
		this.pid = this.process.pid;
		const stdout = this.process.stdout;
		const stderr = this.process.stderr;

		if (!(stdout instanceof ReadableStream) || !(stderr instanceof ReadableStream)) {
			throw new Error(`${this.name} was not started with piped output`);
		}

		this.drains = [this.drain("stdout", stdout), this.drain("stderr", stderr)];
		this.exited = this.process.exited.then(async (code) => {
			await Promise.all(this.drains);
			this.exitCode = code;

			for (const waiter of this.waiters) {
				clearTimeout(waiter.timer);
				waiter.reject(this.failure(`exited with code ${code} before the expected output appeared`));
			}

			this.waiters.clear();

			return code;
		});
	}

	get running(): boolean {
		return this.exitCode === null;
	}

	getLines(stream: ProcessStream): readonly string[] {
		return this.streams[stream].lines;
	}

	async waitForLine(
		predicate: RegExp | ((line: string, stream: ProcessStream) => boolean),
		timeoutMs: number,
		stream: ProcessStream | "either" = "either",
	): Promise<{ line: string; stream: ProcessStream }> {
		const matches =
			predicate instanceof RegExp
				? (line: string) => {
						predicate.lastIndex = 0;

						return predicate.test(line);
					}
				: predicate;

		for (const candidate of stream === "either" ? (["stdout", "stderr"] as const) : [stream]) {
			const line = this.streams[candidate].lines.find((entry) => matches(entry, candidate));

			if (line !== undefined) return { line, stream: candidate };
		}

		if (this.exitCode !== null) throw this.failure(`already exited with code ${this.exitCode}`);

		return await new Promise((resolve, reject) => {
			const waiter: LineWaiter = {
				stream,
				predicate: matches,
				resolve,
				reject,
				timer: setTimeout(() => {
					this.waiters.delete(waiter);
					reject(this.failure(`timed out after ${timeoutMs}ms waiting for output`));
				}, timeoutMs),
			};

			this.waiters.add(waiter);
		});
	}

	async waitForExit(timeoutMs: number): Promise<ProcessResult> {
		let timer: ReturnType<typeof setTimeout> | undefined;

		try {
			const code = await Promise.race([
				this.exited,
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(timeoutError(this.failure(`did not exit within ${timeoutMs}ms`).message)),
						timeoutMs,
					);
				}),
			]);

			await Promise.all(this.drains);

			return { exitCode: code, stdout: this.output("stdout"), stderr: this.output("stderr") };
		} finally {
			if (timer) clearTimeout(timer);
		}
	}

	async stop(signal: NodeJS.Signals = "SIGTERM", timeoutMs = DEFAULT_SHUTDOWN_MS): Promise<ProcessResult> {
		if (this.exitCode === null) this.process.kill(signal);

		try {
			return await this.waitForExit(timeoutMs);
		} catch (error) {
			if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;

			if (this.exitCode === null) this.process.kill("SIGKILL");

			return await this.waitForExit(5_000);
		}
	}

	logs(): string {
		return [
			`[${this.name}] pid=${this.pid} command=${this.command.join(" ")}`,
			"--- stdout ---",
			this.output("stdout"),
			"--- stderr ---",
			this.output("stderr"),
		].join("\n");
	}

	failure(message: string): Error {
		return new Error(`${this.name} ${message}\n${this.logs()}`);
	}

	private async drain(stream: ProcessStream, readable: ReadableStream<Uint8Array>): Promise<void> {
		const reader = readable.getReader();

		try {
			for (;;) {
				const { value, done } = await reader.read();

				if (done) break;
				this.acceptChunk(stream, value);
			}

			this.finishStream(stream);
		} finally {
			reader.releaseLock();
		}
	}

	private acceptChunk(stream: ProcessStream, chunk: Uint8Array): void {
		const state = this.streams[stream];
		const text = state.decoder.decode(chunk, { stream: true });

		if (this.capture === "complete") state.raw += text;
		state.partial += text;
		this.flushLines(stream);
	}

	private flushLines(stream: ProcessStream): void {
		const state = this.streams[stream];

		for (;;) {
			const newline = state.partial.indexOf("\n");

			if (newline < 0) return;
			const line = state.partial.slice(0, newline).replace(/\r$/, "");
			state.partial = state.partial.slice(newline + 1);
			this.acceptLine(stream, line);
		}
	}

	private finishStream(stream: ProcessStream): void {
		const state = this.streams[stream];
		const tail = state.decoder.decode();

		if (this.capture === "complete") state.raw += tail;
		state.partial += tail;
		this.flushLines(stream);

		if (state.partial) this.acceptLine(stream, state.partial.replace(/\r$/, ""));
		state.partial = "";
	}

	private acceptLine(stream: ProcessStream, line: string): void {
		const state = this.streams[stream];
		state.lines.push(line);

		if (this.capture === "bounded" && state.lines.length > this.maxLines) state.lines.shift();

		// oxlint-disable-next-line unicorn/no-useless-spread -- Predicates can mutate the waiter set; only visit the initial snapshot.
		for (const waiter of [...this.waiters]) {
			if (waiter.stream !== "either" && waiter.stream !== stream) continue;

			if (!waiter.predicate(line, stream)) continue;
			clearTimeout(waiter.timer);
			this.waiters.delete(waiter);
			waiter.resolve({ line, stream });
		}
	}

	private output(stream: ProcessStream): string {
		const state = this.streams[stream];

		if (this.capture === "complete") return state.raw;

		return state.lines.join("\n") + (state.lines.length ? "\n" : "");
	}
}
