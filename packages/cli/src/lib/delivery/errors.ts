import { isTransientError } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import type { LifecycleFault, OperationKind } from "./lifecycle-types";

export class DeliveryFailure extends CliError {
	constructor(
		message: string,
		code: string,
		readonly disposition: "retry" | "stop" | "uncertain",
		retryAfterSeconds?: number,
	) {
		super(message, code, undefined, undefined, undefined, retryAfterSeconds);
	}
}

/** Protocol uncertainty takes precedence over transport status (including a 503 after dispatch). */
export function classifyLifecycleFailure(cause: unknown, operation: OperationKind, now: number): LifecycleFault {
	const code = cause instanceof CliError ? cause.code : "delivery_unavailable";
	const status = cause instanceof CliError ? cause.status : undefined;

	if (["delivery_suspended", "recovery_in_progress", "delivery_notice_obsolete"].includes(code))
		return { code, scope: "operation", disposition: "ignore", evidence: "definite-rejection" };

	if (isSessionFailure(cause, code, status))
		return { code, scope: "session", disposition: "stop", evidence: "definite-rejection" };

	if (code === "delivery_outcome_unknown" || code === "fence_installation_requires_inspection")
		return { code, scope: "chat", disposition: "review", evidence: "may-have-committed" };

	if (isChatRemoval(code, status))
		return { code, scope: "chat", disposition: "retire", evidence: "definite-rejection" };

	if (code === "receipt_capacity" || code === "send_request_capacity")
		return { code, scope: "chat", disposition: "review", evidence: "definite-rejection" };

	if ((operation === "send" || operation === "ack") && code !== "writer_fenced")
		return { code, scope: "operation", disposition: "ignore", evidence: "definite-rejection" };

	if (
		operation === "check" ||
		isTransientError(cause) ||
		code === "request_timeout" ||
		(cause instanceof DeliveryFailure && cause.disposition === "retry")
	) {
		return {
			code,
			scope: "operation",
			disposition: "retry",
			evidence: "read-only",
			retryAt: retryDeadline(cause, now),
		};
	}

	return { code, scope: "chat", disposition: "review", evidence: "definite-rejection" };
}

function isSessionFailure(cause: unknown, code: string, status?: number) {
	return (
		(cause instanceof DeliveryFailure && cause.disposition === "stop") ||
		status === 401 ||
		(status === 403 && code === "http_403") ||
		["auth_expired", "assignment_changed", "delivery_identity_mismatch", "native_binding_mismatch"].includes(code)
	);
}

function isChatRemoval(code: string, status?: number) {
	return (
		(status === 404 && code === "chat_not_found") ||
		(status === 403 && ["forbidden", "chat_access_denied"].includes(code))
	);
}

function retryDeadline(cause: unknown, now: number) {
	const seconds = cause instanceof CliError ? cause.retryAfterSeconds : undefined;
	const delay = seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;

	return now + Math.max(5000, Number.isFinite(delay) ? delay : 0);
}
