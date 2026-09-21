import { DirectionalError } from "@server/features/chat/directional-store";
import { captureServerUsage } from "@server/infra/server-usage";
import type { ServerOperation } from "@server/protocol/server-usage";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";

type Completion = { operation?: ServerOperation; timedOut: boolean; completed: boolean };

// Request-scoped state also survives a timeout that returns before the handler.
const completions = new WeakMap<Context, Completion>();

function completion(c: Context) {
	let state = completions.get(c);

	if (!state) {
		state = { timedOut: false, completed: false };
		completions.set(c, state);
	}

	return state;
}

function complete(c: Context, state: Completion) {
	if (!state.operation || state.completed) return;
	state.completed = true;
	const status = state.timedOut ? 504 : c.res.status;

	const outcome =
		!state.timedOut &&
		c.error instanceof DirectionalError &&
		(c.error.code === "append_requires_inspection" || c.error.code === "append_uncertain")
			? "unconfirmed"
			: status < 400
				? "success"
				: status === 429
					? "rate_limited"
					: status < 500
						? "rejected"
						: "service_error";

	captureServerUsage({ event: "server_operation_completed", operation: state.operation, outcome });
}

/** Called at the actual response deadline, even if downstream work never finishes. */
export function markServerOperationTimedOut(c: Context) {
	const state = completion(c);
	state.timedOut = true;
	complete(c, state);
}

export function trackServerOperation(operation: ServerOperation) {
	return createMiddleware(async (c, next) => {
		const state = completion(c);
		state.operation = operation;

		if (state.timedOut) complete(c, state);
		// Hono handles downstream exceptions before resuming middleware.
		await next();
		complete(c, state);
	});
}
