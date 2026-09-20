import { readPiiReport, type PiiReport } from "@yellobook/privacy";
import { PrivacyReply, type PrivacyProgress } from "./messages";

type Snapshot = { active: false } | ({ active: true } & PrivacyProgress);

const IDLE: Snapshot = { active: false };

/** The worker owns model memory. Canceling terminates downloads and inference together. */
export class BrowserPiiDetector {
	private worker?: Worker;
	private timer?: ReturnType<typeof setTimeout>;
	private idle?: ReturnType<typeof setTimeout>;
	private active?: { id: string; reject(error: Error): void };
	private snapshot: Snapshot = IDLE;
	private readonly listeners = new Set<() => void>();
	constructor(
		private readonly createWorker = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
	) {}
	getSnapshot = () => this.snapshot;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);

		return () => {
			this.listeners.delete(listener);
		};
	};
	private update(value: Snapshot) {
		if (
			value.active &&
			this.snapshot.active &&
			value.stage === this.snapshot.stage &&
			value.percent === this.snapshot.percent
		)
			return;
		this.snapshot = value;

		for (const listener of this.listeners) listener();
	}
	private stopWorker() {
		clearTimeout(this.idle);
		this.worker?.terminate();
		this.worker = undefined;
	}
	cancel = () => {
		this.active?.reject(new Error("Privacy check canceled. Nothing was sent."));
		this.stopWorker();
	};

	detect = async (content: string, signal?: AbortSignal): Promise<PiiReport> => {
		signal?.throwIfAborted();

		if (this.active) throw new Error("Another privacy check is in progress. Wait for it to finish.");
		clearTimeout(this.idle);
		const id = crypto.randomUUID();
		this.worker ??= this.createWorker();
		const worker = this.worker;

		return new Promise<PiiReport>((resolve, reject) => {
			const abort = () => finish(undefined, new Error("Your session changed. Try again. Nothing was sent."));

			const finish = (report?: PiiReport, error?: Error) => {
				if (this.active?.id !== id) return;
				clearTimeout(this.timer);
				signal?.removeEventListener("abort", abort);
				this.active = undefined;
				this.update(IDLE);

				if (error) {
					this.stopWorker();
					reject(error);
				} else if (report) {
					this.idle = setTimeout(() => this.stopWorker(), 120_000);
					resolve(report);
				}
			};

			const deadline = (duration: number, message: string) => {
				clearTimeout(this.timer);
				this.timer = setTimeout(() => finish(undefined, new Error(message)), duration);
			};

			let downloadedBytes = -1;

			this.active = { id, reject: (error) => finish(undefined, error) };
			signal?.addEventListener("abort", abort, { once: true });
			this.update({ active: true, stage: "loading" });
			deadline(600_000, "The privacy model took too long to load. Try again. Nothing was sent.");
			worker.onerror = (event) => {
				event.preventDefault();
				finish(
					undefined,
					new Error(
						"Local privacy detection is unavailable in this browser. Try again in an up-to-date browser. Nothing was sent.",
					),
				);
			};

			const reportProgress = (progress: PrivacyProgress) => {
				if (
					progress.stage === "downloading" &&
					progress.downloadedBytes !== undefined &&
					progress.downloadedBytes > downloadedBytes
				) {
					downloadedBytes = progress.downloadedBytes;
					deadline(120_000, "The privacy model download stalled. Try again. Nothing was sent.");
				}

				if (progress.stage === "loading" && this.snapshot.active && this.snapshot.stage === "downloading")
					deadline(600_000, "The privacy model took too long to load. Try again. Nothing was sent.");

				if (progress.stage === "checking" && (!this.snapshot.active || this.snapshot.stage !== "checking")) {
					deadline(30_000, "The privacy check timed out. Shorten the text and try again. Nothing was sent.");
				}

				this.update({ active: true, ...progress });
			};

			worker.onmessage = async (event: MessageEvent<unknown>) => {
				const parsed = PrivacyReply.safeParse(event.data);

				if (!parsed.success) {
					finish(undefined, new Error("Invalid privacy result. Nothing was sent."));

					return;
				}

				const message = parsed.data;

				if (message.id !== id || this.active?.id !== id) return;

				if (message.type === "progress") {
					reportProgress(message.progress);
				} else if (message.type === "error") finish(undefined, new Error(message.message));
				else {
					try {
						await readPiiReport(content, message.report);
						finish(message.report);
					} catch {
						finish(undefined, new Error("The privacy result did not match the text. Nothing was sent."));
					}
				}
			};

			try {
				worker.postMessage({ id, content });
			} catch {
				finish(undefined, new Error("Could not start the local privacy check. Nothing was sent."));
			}
		});
	};
}

export const browserPii = new BrowserPiiDetector();
