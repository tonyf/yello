import { DirectionalError } from "@server/features/chat/directional-store";
import { captureServerUsage } from "@server/infra/server-usage";
import type { ServerOperation } from "@server/protocol/server-usage";
import { createMiddleware } from "hono/factory";

export function trackServerOperation(operation: ServerOperation) {
	return createMiddleware(async (c, next) => {
		// Hono handles downstream exceptions before resuming middleware.
		await next();
		const status = c.res.status;

		const outcome =
			c.error instanceof DirectionalError && c.error.code === "append_requires_inspection"
				? "unconfirmed"
				: status < 400
					? "success"
					: status === 429
						? "rate_limited"
						: status < 500
							? "rejected"
							: "service_error";

		captureServerUsage({ event: "server_operation_completed", operation, outcome });
	});
}
