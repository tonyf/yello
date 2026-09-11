import { CliError } from "@/lib/json-output";
import { clockDeadline, type LifecycleClock } from "./lifecycle-types";

export function commandBudget(clock: LifecycleClock, lifetime: AbortSignal, signal?: AbortSignal) {
	const deadline = clockDeadline(clock, 30000);

	return {
		signal: AbortSignal.any([lifetime, deadline.signal, ...(signal ? [signal] : [])]),
		cancel: deadline.cancel,
	};
}

export function assertCommandActive(signal: AbortSignal) {
	if (signal.aborted)
		throw new CliError("The delivery command was canceled or exceeded its request budget.", "delivery_suspended");
}

/** Cancel a waiter's demand without canceling an effect shared with another caller. */
export async function waitForCommand<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	assertCommandActive(signal);
	const canceled = Promise.withResolvers<never>();
	const abort = () => canceled.reject(new CliError("Delivery command canceled.", "delivery_suspended"));
	signal.addEventListener("abort", abort, { once: true });

	try {
		return await Promise.race([promise, canceled.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}
