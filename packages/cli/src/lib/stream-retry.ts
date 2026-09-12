import { CliError } from "./json-output";

export function streamRetryDelay(cause: unknown, failures: number) {
	const backoff = Math.min(30000, 1000 * 2 ** Math.min(Math.max(0, failures - 1), 5)) + Math.random() * 500;
	const retryAfter = cause instanceof CliError ? (cause.retryAfterSeconds ?? 0) * 1000 : 0;

	return Math.max(backoff, retryAfter);
}

export async function waitForStreamRetry(ms: number, signal: AbortSignal) {
	const deadline = performance.now() + ms;

	while (!signal.aborted && performance.now() < deadline) {
		await new Promise<void>((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", finish);
				resolve();
			};

			const timer = setTimeout(finish, Math.min(2147483647, Math.max(0, deadline - performance.now())));
			signal.addEventListener("abort", finish, { once: true });
		});
	}
}
