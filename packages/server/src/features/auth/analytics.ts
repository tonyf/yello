import { db } from "@server/db";
import { user } from "@server/db/schema";
import { logger } from "@server/infra/logger";
import { postHogConfiguration } from "@server/infra/posthog";
import { identifyServerUser } from "@server/infra/server-usage";
import { eq } from "drizzle-orm";

/** Read committed account values instead of cached sessions or client-supplied properties. */
export async function identifyAnalyticsUser(userId: string) {
	if (!postHogConfiguration()) return;

	try {
		const [person] = await db
			.select({ id: user.id, email: user.email, name: user.name, username: user.username })
			.from(user)
			.where(eq(user.id, userId));

		if (person) identifyServerUser(person);
	} catch {
		// Analytics must not turn a successful signup, login, or profile update into an error.
		logger.warn("Analytics account lookup failed");
	}
}
