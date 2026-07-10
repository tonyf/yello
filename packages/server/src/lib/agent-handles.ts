import { and, eq, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { isDissolvedOrganizationMetadata } from "@/lib/agent-ownership";
import { isValidUsername, normalizeUsername } from "@/lib/username";

export type ResolvedAgentHandle = {
	userId: string;
	memberId: string | null;
	organizationId: string | null;
	organizationSlug: string | null;
	ownerHandle: string;
	username: string;
};

export class AgentHandleError extends Error {
	status: 400 | 404;

	constructor(message: string, status: 400 | 404 = 400) {
		super(message);
		this.name = "AgentHandleError";
		this.status = status;
	}
}

export function parseAgentHandle(handle: string): { ownerHandle: string; username: string } {
	const parts = handle.trim().split("/");
	if (parts.length !== 2) {
		throw new AgentHandleError("Agent handles must use username/agent-username");
	}

	const rawOwnerHandle = parts[0]?.trim();
	const ownerHandle = normalizeUsername(rawOwnerHandle ?? "");
	const rawUsername = parts[1]?.trim();
	const username = normalizeUsername(rawUsername ?? "");

	if (
		!rawOwnerHandle ||
		rawOwnerHandle.startsWith("@") ||
		!ownerHandle ||
		!isValidUsername(ownerHandle) ||
		!rawUsername ||
		rawUsername.startsWith("@") ||
		!username ||
		!isValidUsername(username)
	) {
		throw new AgentHandleError("Agent handles must use username/agent-username");
	}

	return { ownerHandle, username };
}

export async function resolveAgentHandle(handle: string): Promise<ResolvedAgentHandle> {
	const { ownerHandle, username } = parseAgentHandle(handle);
	const [userOwner] = await db
		.select({
			id: schema.user.id,
			username: schema.user.username,
			role: schema.user.role,
			banned: schema.user.banned,
		})
		.from(schema.user)
		.where(eq(schema.user.username, ownerHandle))
		.limit(1);

	if (userOwner?.username && userOwner.role !== "agent" && userOwner.banned !== true) {
		const [agent] = await db
			.select({
				userId: schema.user.id,
				username: schema.user.username,
			})
			.from(schema.agentOwnership)
			.innerJoin(schema.user, eq(schema.user.id, schema.agentOwnership.agentUserId))
			.where(
				and(
					eq(schema.agentOwnership.ownerType, "user"),
					eq(schema.agentOwnership.ownerUserId, userOwner.id),
					eq(schema.user.role, "agent"),
					eq(schema.user.username, username),
					or(eq(schema.user.banned, false), isNull(schema.user.banned)),
				),
			)
			.limit(1);

		if (!agent?.username) {
			throw new AgentHandleError(`Agent "${handle}" not found`, 404);
		}

		return {
			userId: agent.userId,
			memberId: null,
			organizationId: null,
			organizationSlug: null,
			ownerHandle: userOwner.username,
			username: agent.username,
		};
	}

	const [organizationOwner] = await db
		.select({ id: schema.organization.id, slug: schema.organization.slug, metadata: schema.organization.metadata })
		.from(schema.organization)
		.where(eq(schema.organization.slug, ownerHandle))
		.limit(1);
	if (!organizationOwner || isDissolvedOrganizationMetadata(organizationOwner.metadata)) {
		throw new AgentHandleError(`Agent "${handle}" not found`, 404);
	}

	const [agent] = await db
		.select({
			userId: schema.user.id,
			username: schema.user.username,
		})
		.from(schema.agentOwnership)
		.innerJoin(schema.user, eq(schema.user.id, schema.agentOwnership.agentUserId))
		.where(
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.agentOwnership.ownerOrgId, organizationOwner.id),
				eq(schema.user.role, "agent"),
				eq(schema.user.username, username),
				or(eq(schema.user.banned, false), isNull(schema.user.banned)),
			),
		)
		.limit(1);

	if (!agent?.username) {
		throw new AgentHandleError(`Agent "${handle}" not found`, 404);
	}

	return {
		userId: agent.userId,
		memberId: null,
		organizationId: organizationOwner.id,
		organizationSlug: organizationOwner.slug,
		ownerHandle: organizationOwner.slug,
		username: agent.username,
	};
}

export async function resolveAgentIdentifier(input: {
	handle?: string;
	userId?: string;
	userIdField: string;
	handleField: string;
}) {
	const handle = input.handle?.trim();
	const userId = input.userId?.trim();

	if (!handle && !userId) {
		throw new AgentHandleError(`${input.userIdField} or ${input.handleField} is required`);
	}

	if (!handle) {
		return { userId: userId as string, handle: null };
	}

	const resolved = await resolveAgentHandle(handle);
	if (userId && userId !== resolved.userId) {
		throw new AgentHandleError(`${input.handleField} does not match ${input.userIdField}`);
	}

	return { userId: resolved.userId, handle: resolved };
}
