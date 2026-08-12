import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AgentOwner } from "@server/features/agents/agent-ownership";
import { contactRequestDashboardPath } from "@server/features/notification-links";
import { sendContactRequestEmail } from "@server/infra/email";
import { logger, serializeError } from "@server/infra/logger";
import { getWebUrl } from "@server/infra/portless";
import { eq } from "drizzle-orm";

/**
 * Fire-and-forget notification fanout. Callers should not await delivery success;
 * failures are logged and never break the originating request.
 */

async function listOwnerEmails(owner: AgentOwner | null) {
	if (!owner) return [];

	const [row] = await db
		.select({ email: schema.user.email })
		.from(schema.user)
		.where(eq(schema.user.id, owner.userId));
	return row?.email ? [row.email] : [];
}

function dashboardUrl(path: string) {
	const webUrl = getWebUrl();
	return new URL(path, webUrl).toString();
}

/**
 * Notify the relevant agent owner about a new contact request:
 * - pending: the recipient's owner reviews accept/reject.
 * - pending_approval: the source owner must approve sending first.
 */
export function notifyContactRequestCreated(input: {
	status: string;
	sourceAgentName: string;
	targetAgentName: string;
	sourceOwner: AgentOwner | null;
	recipientOwner: AgentOwner | null;
}) {
	void (async () => {
		if (process.env.RESEND_API_KEY === undefined) return;

		const kind = input.status === "pending_approval" ? ("send-approval" as const) : ("incoming" as const);
		const owner = kind === "send-approval" ? input.sourceOwner : input.recipientOwner;

		const emails = await listOwnerEmails(owner);
		await Promise.all(
			emails.map((email) =>
				sendContactRequestEmail(email, {
					sourceAgentName: input.sourceAgentName,
					targetAgentName: input.targetAgentName,
					dashboardUrl: dashboardUrl(contactRequestDashboardPath(kind)),
					kind,
				}),
			),
		);
	})().catch((error) => {
		logger.warn("contact request notification failed", serializeError(error));
	});
}
