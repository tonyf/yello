import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";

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

/** Whether an org membership role can administer the org. */
export function isOrgAdmin(role: string) {
	return role
		.split(",")
		.map((part) => part.trim())
		.some((part) => part === "owner" || part === "admin");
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
