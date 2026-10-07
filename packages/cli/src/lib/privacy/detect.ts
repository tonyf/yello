import type { PiiReport } from "@yellobook/privacy";
import { createPiiReport } from "@yellobook/privacy/detect";
import { MODEL_LABEL_CATEGORIES } from "@yellobook/privacy/model";
import { cliCommand } from "@/lib/current-cli";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { privacyStatus } from "./assets";
import { PrivacyWorker } from "./worker";

export type PiiDetector = (content: string, signal?: AbortSignal) => Promise<PiiReport>;

async function startWorker(signal: AbortSignal) {
	const status = await privacyStatus();
	signal.throwIfAborted();

	if (!status.ready || !status.settings)
		throw new CliError(
			`Local PII detection is required before sending. Run ${cliCommand(["privacy", "setup"])} first.`,
			"privacy_not_ready",
		);
	const worker = new PrivacyWorker(status.runtimePath, status.settings.modelPath, 0.5, 1, 25_000);

	try {
		await worker.ready(signal);

		return worker;
	} catch (error) {
		await worker.close();
		throw error;
	}
}

/** One bounded queue and reusable local model per delivery process, across all chats. */
export class LocalPiiDetector {
	private worker?: PrivacyWorker;
	private queue: Promise<unknown> = Promise.resolve();
	private pending = 0;
	private idle?: ReturnType<typeof setTimeout>;
	constructor(
		private readonly start = startWorker,
		private readonly idleMs = 120_000,
	) {}

	detect: PiiDetector = async (content, parent = requestScope.getStore()) => {
		if (this.pending >= 16) throw new CliError("Local privacy detection is busy. Try again shortly.", "privacy_busy");
		const signal = AbortSignal.any([AbortSignal.timeout(25_000), ...(parent ? [parent] : [])]);
		signal.throwIfAborted();
		this.pending++;
		clearTimeout(this.idle);

		const operation = this.queue
			.then(async () => {
				signal.throwIfAborted();

				try {
					this.worker ??= await this.start(signal);
					const result = await this.worker.classify(content, signal);

					const report = await createPiiReport(
						content,
						result.spans.map((span) => ({
							start: span.start,
							end: span.end,
							category: MODEL_LABEL_CATEGORIES[span.label],
						})),
					);

					signal.throwIfAborted();

					return report;
				} catch (error) {
					await this.close();
					throw error;
				}
			})
			.finally(() => {
				this.pending--;

				if (!this.pending && this.idleMs > 0) {
					this.idle = setTimeout(() => {
						void this.close();
					}, this.idleMs);
					this.idle.unref();
				}
			});

		this.queue = operation.catch(() => {});
		const canceled = Promise.withResolvers<never>();

		const abort = () =>
			canceled.reject(new CliError("Local PII detection canceled; no content was sent.", "privacy_canceled"));

		signal.addEventListener("abort", abort, { once: true });

		try {
			return await Promise.race([operation, canceled.promise]);
		} finally {
			signal.removeEventListener("abort", abort);
		}
	};

	stop() {
		this.worker?.stop();
	}

	async close() {
		clearTimeout(this.idle);
		const worker = this.worker;
		this.worker = undefined;
		await worker?.close();
	}
}

const local = new LocalPiiDetector();

process.once("exit", () => local.stop());

export const detectLocalPii = local.detect;

export const closeLocalPii = () => local.close();
