import { isTransientError } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import type { LifecycleFault, OperationKind } from "./lifecycle-types";

export class DeliveryFailure extends CliError {
	constructor(
		message: string,
		code: string,
		readonly disposition: "retry" | "stop" | "uncertain",
	) {
		super(message, code);
	}
}

/** Protocol uncertainty takes precedence over transport status (including a 503 after dispatch). */
export function classifyLifecycleFailure(error: unknown, operation: OperationKind, now: number): LifecycleFault {
	const code = error instanceof CliError ? error.code : "delivery_unavailable";
	const status = error instanceof CliError ? error.status : undefined;

	if (["delivery_suspended", "recovery_in_progress", "delivery_notice_obsolete"].includes(code))
		return { code, scope: "operation", disposition: "ignore", evidence: "definite-rejection" };

	if (isSessionFailure(error, code, status))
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
		isTransientError(error) ||
		code === "request_timeout" ||
		(error instanceof DeliveryFailure && error.disposition === "retry")
	) {
		return {
			code,
			scope: "operation",
			disposition: "retry",
			evidence: "read-only",
			retryAt: retryDeadline(error, now),
		};
	}

	return { code, scope: "chat", disposition: "review", evidence: "definite-rejection" };
}

function isSessionFailure(error: unknown, code: string, status?: number) {
	return (
		(error instanceof DeliveryFailure && error.disposition === "stop") ||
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

function retryDeadline(error: unknown, now: number) {
	const seconds = error instanceof CliError ? error.retryAfterSeconds : undefined;
	const delay = seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;

	return now + Math.max(5000, Number.isFinite(delay) ? delay : 0);
}
