import { CliError } from "@/lib/json-output";
import { MAX_PRIVACY_INPUT_BYTES, PRIVACY_PROTOCOL } from "./manifest";
import { PrivacyResponse } from "./redaction";

const RESPONSE_LIMIT = 16 * 1024 * 1024;

/** One owned subprocess, sequential requests, no sockets or on-disk plaintext. */
export class PrivacyWorker {
	private readonly process: Bun.Subprocess<"pipe", "pipe", "ignore">;
	private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
	private pending = Buffer.alloc(0);
	private closed = false;
	private busy = false;

	constructor(
		runtime: string,
		model: string,
		threshold: number,
		threads: number,
		private readonly timeoutMs: number,
	) {
		this.process = Bun.spawn([runtime, model, String(threshold), String(threads), String(process.pid)], {
			stdin: "pipe",
			stdout: "pipe",
			stderr: "ignore",
			// Do not inherit model debugging/dump controls or user credentials.
			env: { LC_ALL: "C", SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
		});
		this.reader = this.process.stdout.getReader();
	}

	async ready(signal?: AbortSignal) {
		const line = await this.timed(() => this.readLine(), signal);

		if (line !== `{"protocol":${PRIVACY_PROTOCOL},"ready":true}`)
			throw new CliError("Privacy runtime could not load the model.", "privacy_not_ready");
	}

	async classify(text: string, signal?: AbortSignal) {
		if (this.closed || this.busy)
			throw new CliError("Privacy worker is unavailable or busy.", "privacy_worker_unavailable");
		const bytes = Buffer.from(text, "utf8");

		if (bytes.length > MAX_PRIVACY_INPUT_BYTES)
			throw new CliError("Privacy input exceeds 1 MiB.", "privacy_input_too_large");
		const header = Buffer.alloc(4);
		header.writeUInt32LE(bytes.length);
		this.busy = true;

		try {
			return await this.timed(async () => {
				this.process.stdin.write(header);
				this.process.stdin.write(bytes);
				await this.process.stdin.flush();
				const result = PrivacyResponse.safeParse(JSON.parse(await this.readLine()));

				if (!result.success) throw new Error("Invalid result");

				return result.data;
			}, signal);
		} catch (error) {
			if (error instanceof CliError) throw error;
			throw new CliError("Privacy runtime failed; no text was emitted for this input.", "privacy_inference_failed");
		} finally {
			this.busy = false;
		}
	}

	private async timed<T>(operation: () => Promise<T>, signal?: AbortSignal) {
		if (signal?.aborted)
			throw new CliError("Local privacy detection canceled; no content was sent.", "privacy_canceled");
		const canceled = Promise.withResolvers<never>();

		const abort = () => {
			this.process.kill();
			canceled.reject(new CliError("Local privacy detection canceled; no content was sent.", "privacy_canceled"));
		};

		signal?.addEventListener("abort", abort, { once: true });

		const timer = setTimeout(() => {
			this.process.kill();
			canceled.reject(new CliError("Local privacy inference timed out.", "privacy_timeout"));
		}, this.timeoutMs);

		try {
			return await Promise.race([operation(), canceled.promise]);
		} catch (error) {
			await this.close();
			throw error;
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
		}
	}

	stop() {
		this.process.kill();
	}

	private async readLine(): Promise<string> {
		for (;;) {
			const newline = this.pending.indexOf(10);

			if (newline >= 0) {
				const line = this.pending.subarray(0, newline).toString("utf8");
				this.pending = this.pending.subarray(newline + 1);

				return line;
			}

			const result = await this.reader.read();

			if (result.done)
				throw new CliError("Privacy runtime stopped before completing the request.", "privacy_inference_failed");
			this.pending = Buffer.concat([this.pending, result.value]);

			if (this.pending.length > RESPONSE_LIMIT)
				throw new CliError("Privacy runtime response is too large.", "privacy_invalid_response");
		}
	}

	async close() {
		if (!this.closed) {
			this.closed = true;
			this.process.kill();
			await this.reader.cancel().catch(() => undefined);
		}

		await this.process.exited;
	}
}
