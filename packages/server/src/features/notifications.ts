import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { type AgentOwner, resolveAgentOwner } from "@server/features/agents/agent-ownership";
import { isOrgAdmin } from "@server/features/auth/authorization";
import { contactRequestDashboardPath } from "@server/features/notification-links";
import { sendContactRequestEmail, sendPiiShareEmail } from "@server/infra/email";
import { logger, serializeError } from "@server/infra/logger";
import { getWebUrl } from "@server/infra/portless";
import { eq } from "drizzle-orm";

/**
 * Fire-and-forget notification fanout. Callers should not await delivery success;
 * failures are logged and never break the originating request.
 */

async function listOrgAdminEmails(organizationId: string) {
	const rows = await db
		.select({ email: schema.user.email, role: schema.member.role })
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(eq(schema.member.organizationId, organizationId));
	return Array.from(
		new Set(
			rows
				.filter((row) => isOrgAdmin(row.role))
				.map((row) => row.email)
				.filter(Boolean),
		),
	);
}

async function listOwnerEmails(owner: AgentOwner | null) {
	if (!owner) return [];
	if (owner.type === "organization") return listOrgAdminEmails(owner.organizationId);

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
 * Notify the relevant org admins about a new contact request:
 * - pending: the recipient org reviews accept/reject.
 * - pending_approval: the source org must approve sending first.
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

async function getUserName(userId: string): Promise<string | null> {
	const [row] = await db
		.select({ name: schema.user.name })
		.from(schema.user)
		.where(eq(schema.user.id, userId))
		.limit(1);
	return row?.name ?? null;
}

/**
 * Notify the sending agent's owner approvers that an outbound value needs explicit
 * permission to share. Shows the masked preview + agent-supplied context — never the raw value.
 */
export function notifyPiiShareRequested(input: {
	chatId: string;
	agentUserId: string;
	contactUserId: string;
	previews: { category: string; preview: string }[];
	context?: string | null;
}) {
	void (async () => {
		if (process.env.RESEND_API_KEY === undefined) return;
		if (input.previews.length === 0) return;

		const [owner, agentName, contactName] = await Promise.all([
			resolveAgentOwner(input.agentUserId),
			getUserName(input.agentUserId),
			getUserName(input.contactUserId),
		]);
		const emails = await listOwnerEmails(owner);
		if (emails.length === 0) return;

		await Promise.all(
			emails.map((email) =>
				sendPiiShareEmail(email, {
					agentName: agentName ?? "Your agent",
					contactName: contactName ?? "another agent",
					previews: input.previews,
					context: input.context ?? null,
					dashboardUrl: dashboardUrl("/dashboard/permissions"),
				}),
			),
		);
	})().catch((error) => {
		logger.warn("pii share notification failed", serializeError(error));
	});
}
