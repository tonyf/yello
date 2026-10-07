import { captureException } from "@sentry/bun";
import type { BetterAuthOptions } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { logger, serializeError } from "./logger";

/** Better Auth and Better Call otherwise print raw errors, inputs, and callback URLs. */
export const serverAuthDiagnostics = {
	logger: {
		log: (level, _message, ...args) =>
			logger[level]("Authentication diagnostic", { errors: args.map(serializeError) }),
	},
	onAPIError: {
		onError: (error) => {
			if (isAPIError(error)) return;
			logger.error("Authentication request failed", serializeError(error));
			captureException(error);
			// An APIError is converted to a response without Better Call's raw console fallback.
			throw new APIError("INTERNAL_SERVER_ERROR", { message: "Internal server error" });
		},
	},
} satisfies Pick<BetterAuthOptions, "logger" | "onAPIError">;
