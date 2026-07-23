import type * as schema from "@server/db/schema";
import { canManageAgent } from "@server/lib/agents/agent-ownership";
import { type AuthenticatedAuthType, agentSessionHasCapability } from "@server/lib/auth/auth";
import { contactCapabilityContext } from "@server/lib/contacts/contact-capability-context";
import { buildPaginatedResponse, type parsePaginationParams } from "@server/lib/platform/pagination";

export type ContactRequestScope =
	| { type: "agent"; agentUserId: string }
	| { type: "managed_agents"; agentUserIds: string[] };

export type ContactRequestRecord = typeof schema.contactRequest.$inferSelect;

export async function resolveRequestCallerScope(caller: AuthenticatedAuthType["user"], request: ContactRequestRecord) {
	const [canManageSource, canManageTarget] = await Promise.all([
		canManageAgent(caller.id, request.sourceAgentUserId),
		canManageAgent(caller.id, request.targetAgentUserId),
	]);
	return {
		canManageSource,
		canManageTarget,
		isSourceAgent: caller.role === "agent" && caller.id === request.sourceAgentUserId,
		isTargetAgent: caller.role === "agent" && caller.id === request.targetAgentUserId,
	};
}

export function pendingApprovalIsHidden(
	request: ContactRequestRecord,
	scope: Awaited<ReturnType<typeof resolveRequestCallerScope>>,
) {
	return (
		request.status === "pending_approval" && !scope.canManageSource && (scope.canManageTarget || scope.isTargetAgent)
	);
}

export function paginatedContactRequests<T>(
	data: T[],
	total: number,
	pagination: ReturnType<typeof parsePaginationParams>,
	scope: ContactRequestScope,
) {
	return { ...buildPaginatedResponse(data, total, pagination), scope };
}

export function agentHasContactCapability(
	agentSession: AuthenticatedAuthType["agentSession"],
	capability: "contacts:list" | "contacts:request" | "contacts:approve",
	callerUserId: string,
	targetAgentUserId: string,
) {
	return (
		!!agentSession &&
		callerUserId === targetAgentUserId &&
		agentSessionHasCapability(agentSession, capability, contactCapabilityContext(targetAgentUserId))
	);
}
