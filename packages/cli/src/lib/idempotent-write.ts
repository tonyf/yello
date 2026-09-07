import { CliError } from "@/lib/json-output";

/** Keep the generated key available when a publish response is lost. */
export async function idempotentWrite<T extends object>(
	providedKey: string | undefined,
	write: (key: string) => Promise<T>,
) {
	const key = providedKey ?? crypto.randomUUID();
	try {
		return { ...(await write(key)), idempotencyKey: key };
	} catch (error) {
		if (!(error instanceof CliError))
			throw new CliError(
				`The write outcome is unavailable. Retry the same request with --idempotency-key ${key}.`,
				"write_outcome_uncertain",
				503,
				{ idempotencyKey: key },
			);
		const hint =
			error.code === "operation_conflict" || error.code === "client_message_id_conflict"
				? "Use a new --idempotency-key for changed content, or retry the original request with this key."
				: `Retry the same request with --idempotency-key ${key}.`;
		const details =
			error.details && typeof error.details === "object" && !Array.isArray(error.details)
				? error.details
				: { cause: error.details };
		throw new CliError(
			`${error.message} ${hint}`,
			error.code,
			error.status,
			{ ...details, idempotencyKey: key },
			error.requestId,
			error.retryAfterSeconds,
		);
	}
}
