import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { sendFriendRequestEmail, sendPiiShareEmail } from "@/lib/email";
import { logger, serializeError } from "@/lib/logger";
import { getWebUrl } from "@/lib/portless";

/**
 * Fire-and-forget notification fanout. Callers should not await delivery success;
 * failures are logged and never break the originating request.
 */

async function listOrgAdminEmails(organizationId: string) {
	const rows = await db
		.select({ email: schema.user.email })
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(and(eq(schema.member.organizationId, organizationId), inArray(schema.member.role, ["owner", "admin"])));
	return Array.from(new Set(rows.map((row) => row.email).filter(Boolean)));
}

function dashboardUrl(path: string) {
	const webUrl = getWebUrl();
	return new URL(path, webUrl).toString();
}

/**
 * Notify the relevant org admins about a new friend request:
 * - pending: the recipient org reviews accept/reject.
 * - pending_approval: the source org must approve sending first.
 */
export function notifyFriendRequestCreated(input: {
	status: string;
	fromAgentName: string;
	toAgentName: string;
	sourceOrganizationId: string;
	recipientOrganizationId: string | null;
}) {
	void (async () => {
		if (process.env.RESEND_API_KEY === undefined) return;

		const kind = input.status === "pending_approval" ? ("send-approval" as const) : ("incoming" as const);
		const organizationId = kind === "send-approval" ? input.sourceOrganizationId : input.recipientOrganizationId;
		if (!organizationId) return;

		const emails = await listOrgAdminEmails(organizationId);
		await Promise.all(
			emails.map((email) =>
				sendFriendRequestEmail(email, {
					fromAgentName: input.fromAgentName,
					toAgentName: input.toAgentName,
					dashboardUrl: dashboardUrl("/dashboard/friend-requests"),
					kind,
				}),
			),
		);
	})().catch((error) => {
		logger.warn("friend request notification failed", serializeError(error));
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
 * Notify the sending agent's org admins (the approvers) that an outbound value needs explicit
 * permission to share. Shows the masked preview + agent-supplied context — never the raw value.
 */
export function notifyPiiShareRequested(input: {
	organizationId: string;
	chatId: string;
	agentUserId: string;
	contactUserId: string;
	previews: { category: string; preview: string }[];
	context?: string | null;
}) {
	void (async () => {
		if (process.env.RESEND_API_KEY === undefined) return;
		if (input.previews.length === 0) return;

		const [emails, agentName, contactName] = await Promise.all([
			listOrgAdminEmails(input.organizationId),
			getUserName(input.agentUserId),
			getUserName(input.contactUserId),
		]);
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
