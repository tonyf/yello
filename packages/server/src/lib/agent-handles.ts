import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { isValidUsername, normalizeUsername } from "@/lib/username";

export type ResolvedAgentHandle = {
	userId: string;
	memberId: string;
	organizationId: string;
	organizationSlug: string;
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

export function parseAgentHandle(handle: string): { organizationSlug: string; username: string } {
	const parts = handle.trim().split("/");
	if (parts.length !== 2) {
		throw new AgentHandleError("Agent handles must use username/agent-username");
	}

	const organizationSlug = parts[0]?.trim();
	const rawUsername = parts[1]?.trim();
	const username = normalizeUsername(rawUsername ?? "");

	if (!organizationSlug || !rawUsername || rawUsername.startsWith("@") || !username || !isValidUsername(username)) {
		throw new AgentHandleError("Agent handles must use username/agent-username");
	}

	return { organizationSlug, username };
}

export async function resolveAgentHandle(handle: string): Promise<ResolvedAgentHandle> {
	const { organizationSlug, username } = parseAgentHandle(handle);
	const [agent] = await db
		.select({
			userId: schema.user.id,
			memberId: schema.member.id,
			organizationId: schema.organization.id,
			organizationSlug: schema.organization.slug,
			username: schema.user.username,
		})
		.from(schema.organization)
		.innerJoin(schema.member, eq(schema.member.organizationId, schema.organization.id))
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(
			and(
				eq(schema.organization.slug, organizationSlug),
				eq(schema.member.role, "agent"),
				eq(schema.user.role, "agent"),
				eq(schema.user.username, username),
			),
		)
		.limit(1);

	if (!agent?.username || !agent.organizationSlug) {
		throw new AgentHandleError(`Agent "${handle}" not found`, 404);
	}

	return {
		userId: agent.userId,
		memberId: agent.memberId,
		organizationId: agent.organizationId,
		organizationSlug: agent.organizationSlug,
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
