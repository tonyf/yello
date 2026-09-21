import { AGENT_AUTH_ERROR_CODES } from "@better-auth/agent-auth";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { auth } from "@server/features/auth/auth";
import {
	requireAgentScopeMembership,
	requirePublicAgentCapacity,
	syncPublicAgentUsage,
} from "@server/features/billing";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { captureServerUsage } from "@server/infra/server-usage";
import { persistentAgentBindingMessage } from "@server/protocol/username";
import type { AgentProfile } from "@server/schemas/agents";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

type ApproveDeviceRuntimeInput = {
	headers: Headers;
	approvalId: string;
	userCode: string;
	capabilities?: string[];
	userId: string;
};

type DeviceApprovalLookup = {
	agentId: string;
	userCode: string;
};

type LifecycleFailure = { ok: false; response: Response };

type LifecycleResult<T> = ({ ok: true } & T) | LifecycleFailure;

function lifecycleFailure(error: string, message: string, status: number): LifecycleFailure {
	return { ok: false, response: Response.json({ error, message }, { status }) };
}

async function responseErrorCode(response: Response): Promise<string | null> {
	const body = await response
		.clone()
		.json()
		.catch(() => null);

	const parsed = z
		.object({
			error: z.string().optional().catch(undefined),
			code: z.string().optional().catch(undefined),
		})
		.safeParse(body);

	return parsed.data?.error ?? parsed.data?.code ?? null;
}

function normalizeDeviceApprovalCode(code: string) {
	const stripped = code.replaceAll(/[^A-Z0-9]/gi, "").toUpperCase();

	if (stripped.length !== 8) return code.toUpperCase();

	return `${stripped.slice(0, 4)}-${stripped.slice(4)}`;
}

async function hashDeviceApprovalCode(code: string) {
	const normalized = normalizeDeviceApprovalCode(code);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));

	return Buffer.from(digest).toString("base64url");
}

async function findDeviceApproval(input: DeviceApprovalLookup) {
	return db.query.approvalRequest.findFirst({
		where: {
			agentId: { eq: input.agentId },
			method: { eq: "device_authorization" },
			userCodeHash: { eq: await hashDeviceApprovalCode(input.userCode) },
		},
		columns: { id: true, agentId: true, status: true, expiresAt: true, bindingMessage: true },
	});
}

async function findPendingCapabilities(agentId: string) {
	const grants = await db.query.agentCapabilityGrant.findMany({
		where: { agentId: { eq: agentId }, status: { eq: "pending" } },
		columns: { capability: true },
	});

	return [...new Set(grants.map((grant) => grant.capability))];
}

/** Return only code-verified, unexpired details needed by the approval page. */
export async function getPendingAgentApproval(input: DeviceApprovalLookup) {
	const approval = await findDeviceApproval(input);

	if (!approval?.agentId || approval.status !== "pending" || approval.expiresAt.getTime() <= Date.now()) {
		return null;
	}

	const [runtime, capabilities] = await Promise.all([
		db.query.agentAuth.findFirst({
			where: { id: { eq: approval.agentId }, status: { in: ["pending", "active"] } },
			columns: { id: true, name: true, status: true, mode: true },
		}),
		findPendingCapabilities(approval.agentId),
	]);

	if (!runtime) return null;

	return {
		agentId: runtime.id,
		name: runtime.name,
		status: runtime.status,
		mode: runtime.mode,
		capabilities,
		bindingMessage: approval.bindingMessage ?? null,
		expiresAt: approval.expiresAt.toISOString(),
	};
}

/**
 * Deny only the exact pending device request proven by its user code.
 * Agent Auth 0.6 does not validate user_code for denial itself, so this
 * application boundary must verify the code before delegating the action.
 */
export async function denyEphemeralAgentRuntime(
	input: DeviceApprovalLookup & { headers: Headers },
): Promise<LifecycleResult<{ agentId: string }>> {
	const approval = await findDeviceApproval(input);

	if (!approval?.agentId || approval.status !== "pending" || approval.expiresAt.getTime() <= Date.now()) {
		return lifecycleFailure("approval_not_found", "Device approval request not found or expired", 404);
	}

	const response = await auth.api.approveCapability({
		headers: input.headers,
		body: {
			approval_id: approval.id,
			user_code: input.userCode,
			action: "deny",
		},
		asResponse: true,
	});

	if (!response.ok) return { ok: false, response };

	return { ok: true, agentId: approval.agentId };
}

/**
 * Agent Auth owns device approval, runtime activation, and host transfer. Yello
 * only verifies the condition its profile binding needs: the exact runtime is
 * active for the current user.
 */
export async function approveDeviceRuntime(
	input: ApproveDeviceRuntimeInput,
): Promise<LifecycleResult<{ runtime: { id: string; name: string } }>> {
	const approval = await db.query.approvalRequest.findFirst({
		where: {
			id: { eq: input.approvalId },
			method: { eq: "device_authorization" },
		},
		columns: { agentId: true, status: true },
	});

	if (!approval?.agentId) {
		return lifecycleFailure("approval_not_found", "Device approval request not found", 404);
	}

	if (approval.status !== "approved") {
		const body: Parameters<typeof auth.api.approveCapability>[0]["body"] = {
			approval_id: input.approvalId,
			user_code: input.userCode,
			action: "approve",
		};

		if (input.capabilities?.length) body.capabilities = input.capabilities;
		const response = await auth.api.approveCapability({ headers: input.headers, body, asResponse: true });

		if (!response.ok) {
			const errorCode = await responseErrorCode(response);

			if (errorCode !== AGENT_AUTH_ERROR_CODES.CAPABILITY_REQUEST_ALREADY_RESOLVED.code) {
				return { ok: false, response };
			}
		}
	}

	const runtime = await db.query.agentAuth.findFirst({
		where: { id: { eq: approval.agentId } },
		columns: { id: true, name: true, status: true, userId: true },
	});

	if (runtime?.status !== "active" || runtime.userId !== input.userId) {
		return lifecycleFailure("runtime_not_active", "Approved runtime is not active for this user", 409);
	}

	return { ok: true, runtime: { id: runtime.id, name: runtime.name } };
}

export async function activateEphemeralAgentRuntime(
	input: DeviceApprovalLookup & {
		headers: Headers;
		userId: string;
		organizationId: string | null;
		username: string;
		isPublic: boolean;
	},
): Promise<LifecycleResult<{ created: boolean; profile: AgentProfile }>> {
	const approval = await findDeviceApproval(input);

	if (!approval?.agentId || !approvalIsUsable(approval)) {
		return lifecycleFailure("approval_not_found", "Device approval request not found or expired", 404);
	}

	const capabilities = approval.status === "pending" ? await findPendingCapabilities(approval.agentId) : undefined;

	const approved = await approveDeviceRuntime({
		headers: input.headers,
		approvalId: approval.id,
		userCode: input.userCode,
		capabilities,
		userId: input.userId,
	});

	if (!approved.ok) return approved;

	const result = await db.transaction(async (tx) => {
		// Serialize retries on this runtime before checking capacity; a repeat consumes no slot.
		const [runtime] = await tx
			.select({
				id: schema.agentAuth.id,
				status: schema.agentAuth.status,
				userId: schema.agentAuth.userId,
				expiresAt: schema.agentAuth.expiresAt,
			})
			.from(schema.agentAuth)
			.where(eq(schema.agentAuth.id, approved.runtime.id))
			.for("update");

		if (
			!runtime ||
			runtime.status !== "active" ||
			runtime.userId !== input.userId ||
			(runtime.expiresAt && runtime.expiresAt <= new Date())
		)
			return { created: false, profile: undefined, inactive: true };
		const existing = await tx.query.agentProfile.findFirst({ where: { agentAuthId: { eq: approved.runtime.id } } });

		if (existing) return { created: false, profile: existing, inactive: false };
		await requireAgentScopeMembership(tx, input);

		if (input.isPublic) await requirePublicAgentCapacity(tx, input);

		// Wall-clock expiry can pass while waiting for the provider, despite the row lock.
		if (runtime.expiresAt && runtime.expiresAt <= new Date())
			return { created: false, profile: undefined, inactive: true };
		const now = new Date();

		const [created] = await tx
			.insert(schema.agentProfile)
			.values({
				name: approved.runtime.name,
				username: input.username,
				description: null,
				image: null,
				visibility: input.isPublic ? "public" : "private",
				kind: "ephemeral",
				userId: input.userId,
				organizationId: input.organizationId,
				agentAuthId: approved.runtime.id,
				createdAt: now,
				updatedAt: now,
			})
			.onConflictDoNothing()
			.returning();

		return { created: Boolean(created), profile: created, inactive: false };
	});

	if (result.inactive)
		return lifecycleFailure("runtime_not_active", "Approved runtime is not active for this user", 409);

	if (result.created && result.profile) {
		captureServerUsage({ event: "agent_profile_created", kind: "ephemeral" }, { userId: input.userId });
		captureServerUsage({ event: "agent_runtime_bound", kind: "ephemeral" }, { userId: input.userId });

		if (result.profile.visibility === "public") void syncPublicAgentUsage(result.profile);

		return { ok: true, created: true, profile: result.profile };
	}

	const existing =
		result.profile ??
		(await db.query.agentProfile.findFirst({ where: { agentAuthId: { eq: approved.runtime.id } } }));

	if (existing?.kind === "ephemeral" && existing.userId === input.userId)
		return { ok: true, created: false, profile: existing };

	if (existing) return lifecycleFailure("binding_conflict", "Runtime is already linked to another agent", 409);

	return lifecycleFailure("username_taken", "Username is already taken", 409);
}

type BindPersistentAgentInput = DeviceApprovalLookup & {
	headers: Headers;
	targetAgentId: string;
	capabilities?: string[];
	userId: string;
};

async function revokePreviousRuntime(input: BindPersistentAgentInput, agentAuthId: string): Promise<void> {
	try {
		await auth.api.revokeAgent({
			headers: input.headers,
			body: { agent_id: agentAuthId },
			asResponse: true,
		});
	} catch {
		// The profile pointer is the Yello authorization boundary. Once it moves,
		// the old runtime cannot act as this profile; revocation is cleanup only.
	}
}

export async function bindPersistentAgentRuntime(
	input: BindPersistentAgentInput,
): Promise<LifecycleResult<{ profile: AgentProfile }>> {
	const target = await db.query.agentProfile.findFirst({
		where: {
			id: { eq: input.targetAgentId },
			userId: { eq: input.userId },
		},
	});

	if (!target) return lifecycleFailure("agent_not_found", "Agent not found", 404);

	if (target.kind !== "persistent") {
		return lifecycleFailure("not_persistent", "Only persistent agents can be bound", 409);
	}

	const approval = await findDeviceApproval(input);

	if (!approval?.agentId || !approvalIsUsable(approval)) {
		return lifecycleFailure("approval_not_found", "Device approval request not found or expired", 404);
	}

	// Match the durable request to the authenticated owner before approving or replacing any runtime.
	const owner = await db.query.user.findFirst({ where: { id: { eq: input.userId } } });

	if (!owner?.username || approval.bindingMessage !== persistentAgentBindingMessage(owner.username, target.username)) {
		return lifecycleFailure("binding_target_mismatch", "Approval was requested for a different profile", 409);
	}

	const approved = await approveDeviceRuntime({ ...input, approvalId: approval.id });

	if (!approved.ok) return approved;

	if (target.agentAuthId === approved.runtime.id) return { ok: true, profile: target };

	try {
		const [updated] = await db
			.update(schema.agentProfile)
			.set({ agentAuthId: approved.runtime.id, updatedAt: new Date() })
			.where(
				and(
					eq(schema.agentProfile.id, target.id),
					eq(schema.agentProfile.userId, input.userId),
					eq(schema.agentProfile.kind, "persistent"),
					target.agentAuthId
						? eq(schema.agentProfile.agentAuthId, target.agentAuthId)
						: isNull(schema.agentProfile.agentAuthId),
				),
			)
			.returning();

		if (!updated) return lifecycleFailure("binding_conflict", "Agent binding changed; try again", 409);
		captureServerUsage({ event: "agent_runtime_bound", kind: "persistent" }, { userId: input.userId });

		if (target.agentAuthId) await revokePreviousRuntime(input, target.agentAuthId);

		return { ok: true, profile: updated };
	} catch (error) {
		if (!isUniqueViolation(error)) throw error;

		return recoverPersistentBinding(target.id, input.userId, approved.runtime.id);
	}
}

function approvalIsUsable(approval: NonNullable<Awaited<ReturnType<typeof findDeviceApproval>>>) {
	return (
		(approval.status === "pending" || approval.status === "approved") &&
		(approval.status !== "pending" || approval.expiresAt.getTime() > Date.now())
	);
}

async function recoverPersistentBinding(
	targetId: string,
	userId: string,
	runtimeId: string,
): Promise<LifecycleResult<{ profile: AgentProfile }>> {
	const current = await db.query.agentProfile.findFirst({
		where: { id: { eq: targetId }, userId: { eq: userId } },
	});

	if (current?.agentAuthId === runtimeId) {
		return { ok: true, profile: current };
	}

	return lifecycleFailure("binding_conflict", "Runtime or agent binding changed; try again", 409);
}
