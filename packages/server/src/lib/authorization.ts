import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq } from "drizzle-orm";

/**
 * Verify the caller is a non-agent member of the given org.
 * Returns the membership row or null.
 */
export async function requireHumanUser(userId: string, organizationId: string) {
	const [membership] = await db
		.select({ role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId)));

	if (!membership) {
		return null;
	}
	return membership;
}

export function hasOrgRole(roles: string, role: string) {
	return normalizeOrganizationRoles(roles).includes(role);
}

/**
 * Parse Better Auth's string-or-array organization role representation into
 * exact, whitespace-normalized tokens. Keep this at Yello's authorization
 * boundary: Better Auth 1.6.14 does not normalize every creator-role check.
 */
export function normalizeOrganizationRoles(roles: string | string[]) {
	return (Array.isArray(roles) ? roles : [roles])
		.flatMap((value) => value.split(","))
		.map((value) => value.trim())
		.filter(Boolean);
}

/** Canonical database representation for a Better Auth organization role set. */
export function canonicalizeOrganizationRoles(roles: string | string[]) {
	return normalizeOrganizationRoles(roles).join(",");
}

/** Whether an org membership role can administer the org. */
export function isOrgAdmin(role: string) {
	return hasOrgRole(role, "owner") || hasOrgRole(role, "admin");
}

/** Owner invitations can only be mutated by another owner. */
export async function canManageInvitationRole(userId: string, organizationId: string, invitationRole: string) {
	return canAssignOrganizationRoles(userId, organizationId, invitationRole);
}

/** Only an existing organization owner may assign a role set containing owner. */
export async function canAssignOrganizationRoles(
	userId: string,
	organizationId: string,
	requestedRoles: string | string[],
) {
	if (!normalizeOrganizationRoles(requestedRoles).includes("owner")) return true;
	const membership = await requireHumanUser(userId, organizationId);
	return !!membership && hasOrgRole(membership.role, "owner");
}

export async function canCreateOrResendInvitation({
	userId,
	organizationId,
	email,
	requestedRole,
	resend,
}: {
	userId: string;
	organizationId: string;
	email: string;
	requestedRole: string;
	resend: boolean;
}) {
	let effectiveRole = requestedRole;
	if (resend) {
		const [pendingInvitation] = await db
			.select({ role: schema.invitation.role })
			.from(schema.invitation)
			.where(
				and(
					eq(schema.invitation.organizationId, organizationId),
					eq(schema.invitation.email, email.toLowerCase()),
					eq(schema.invitation.status, "pending"),
				),
			)
			.limit(1);
		effectiveRole = pendingInvitation?.role ?? requestedRole;
	}
	return canManageInvitationRole(userId, organizationId, effectiveRole);
}

export async function canCancelInvitation(userId: string, invitationId: string) {
	const [invitation] = await db
		.select({ organizationId: schema.invitation.organizationId, role: schema.invitation.role })
		.from(schema.invitation)
		.where(eq(schema.invitation.id, invitationId))
		.limit(1);
	if (!invitation) return true;
	return canManageInvitationRole(userId, invitation.organizationId, invitation.role ?? "");
}

/**
 * Verify the caller can administer the given org.
 * Returns the membership row or null.
 */
export async function requireOrgAdmin(userId: string, organizationId: string) {
	const [membership] = await db
		.select({ id: schema.member.id, role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId)));

	if (!membership || !isOrgAdmin(membership.role)) {
		return null;
	}
	return membership;
}

/**
 * Verify the caller is a member of the given org.
 * Returns the membership row or null.
 */
export async function requireOrgMember(userId: string, organizationId: string) {
	const [membership] = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId)));
	return membership ?? null;
}
