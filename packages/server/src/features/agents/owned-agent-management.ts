import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { deleteManagedAvatar } from "@server/features/avatars/service";
import {
	type AgentBillingScope,
	billingCustomerId,
	lockPublicAgentScope,
	requirePublicAgentCapacity,
	syncPublicAgentUsage,
} from "@server/features/billing";
import { logger } from "@server/infra/logger";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { deleteAgentStreams, deleteChatStreams } from "@server/infra/s2";
import type { AgentProfile, OwnedAgentUpdateBody } from "@server/schemas/agents";
import { and, eq, or } from "drizzle-orm";

export class OwnedAgentError extends Error {
	constructor(
		public readonly status: 400 | 404 | 409,
		public readonly code: string,
		message: string,
	) {
		super(message);
	}
}

export async function lockOwnedAgent(tx: DbTransaction, agentId: string, userId: string) {
	const owned = and(eq(schema.agentProfile.id, agentId), eq(schema.agentProfile.userId, userId));
	const [snapshot] = await tx.select().from(schema.agentProfile).where(owned);

	if (!snapshot) throw new OwnedAgentError(404, "agent_not_found", "Agent not found");

	// Runtime deletion takes its row lock before applying the profile FK action.
	// Match that order, then recheck the binding under the profile lock so a
	// concurrent binder cannot cause us to mutate or revoke the wrong runtime.
	const [runtime] = snapshot.agentAuthId
		? await tx.select().from(schema.agentAuth).where(eq(schema.agentAuth.id, snapshot.agentAuthId)).for("update")
		: [];

	const [profile] = await tx.select().from(schema.agentProfile).where(owned).for("update");

	if (!profile) throw new OwnedAgentError(404, "agent_not_found", "Agent not found");

	if (profile.agentAuthId !== snapshot.agentAuthId) {
		throw new OwnedAgentError(409, "agent_changed", "Agent runtime changed; refresh and try again");
	}

	if (runtime && runtime.userId !== userId) {
		throw new OwnedAgentError(409, "runtime_owner_mismatch", "Agent runtime does not belong to the owner");
	}

	return { profile, runtime, owned };
}

async function validateOrganization(
	tx: DbTransaction,
	userId: string,
	profile: AgentProfile,
	body: OwnedAgentUpdateBody,
) {
	const organizationId = body.organizationId === undefined ? profile.organizationId : body.organizationId;
	const visibility = body.visibility ?? profile.visibility;

	if (visibility === "organization" && !organizationId) {
		throw new OwnedAgentError(400, "organization_required", "Select an organization before sharing an agent with it");
	}

	if (organizationId && (body.organizationId !== undefined || visibility === "organization")) {
		const [membership] = await tx
			.select({ id: schema.member.id })
			.from(schema.member)
			.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId)))
			.for("share");

		if (!membership) throw new OwnedAgentError(400, "invalid_organization", "Choose an organization you belong to");
	}
}

function validateKindRuntime(
	profile: AgentProfile,
	runtime: typeof schema.agentAuth.$inferSelect | undefined,
	kind: AgentProfile["kind"],
) {
	if (kind === profile.kind) return;

	if (!runtime || runtime.status !== "active" || (runtime.expiresAt && runtime.expiresAt <= new Date())) {
		throw new OwnedAgentError(409, "active_runtime_required", "Changing agent kind requires an active runtime");
	}
}

export async function updateOwnedAgent(agentId: string, userId: string, body: OwnedAgentUpdateBody) {
	const syncScopes: AgentBillingScope[] = [];

	try {
		const result = await db.transaction(async (tx) => {
			const { profile, runtime, owned } = await lockOwnedAgent(tx, agentId, userId);
			await validateOrganization(tx, userId, profile, body);
			const next = { ...profile, ...body };

			const [cloudChat] = await tx
				.select({ id: schema.mcpChatBinding.id })
				.from(schema.mcpChatBinding)
				.where(eq(schema.mcpChatBinding.profileId, profile.id));

			if (cloudChat && next.kind !== "persistent")
				throw new OwnedAgentError(
					400,
					"cloud_chat_profile_is_persistent",
					"Cloud chat agents keep a persistent profile",
				);

			// Serialize public kind changes with admissions before checking expiry:
			// an ephemeral identity must not disappear from the count mid-conversion.
			if (next.kind !== profile.kind && next.visibility === "public") await lockPublicAgentScope(tx, next);
			validateKindRuntime(profile, runtime, next.kind);

			if (
				next.visibility === "public" &&
				(profile.visibility !== "public" || billingCustomerId(profile) !== billingCustomerId(next))
			) {
				await requirePublicAgentCapacity(tx, next);
			}

			// Entitlement lookup can take time; recheck wall-clock expiry before committing a kind change.
			validateKindRuntime(profile, runtime, next.kind);

			if (profile.visibility === "public") syncScopes.push(profile);

			if (next.visibility === "public") syncScopes.push(next);

			const [updated] = await tx
				.update(schema.agentProfile)
				.set({ ...body, updatedAt: new Date() })
				.where(owned)
				.returning();

			if (!updated) throw new OwnedAgentError(404, "agent_not_found", "Agent not found");

			return updated;
		});

		for (const scope of new Map(syncScopes.map((scope) => [billingCustomerId(scope), scope])).values())
			void syncPublicAgentUsage(scope);

		return result;
	} catch (error) {
		if (isUniqueViolation(error)) throw new OwnedAgentError(409, "username_taken", "Username is already taken");
		throw error;
	}
}

export async function deleteOwnedAgent(agentId: string, userId: string) {
	const deleted = await db.transaction(async (tx) => {
		const { profile, runtime, owned } = await lockOwnedAgent(tx, agentId, userId);

		// The profile lock also blocks new referencing chats until the cascade
		// commits, making this the exact set the client must evict.
		const chats = await tx
			.select({ id: schema.chat.id })
			.from(schema.chat)
			.where(or(eq(schema.chat.agentAId, agentId), eq(schema.chat.agentBId, agentId)));

		if (runtime) {
			const now = new Date();
			// Mirror @better-auth/agent-auth 0.6.2 revokeAgent, in this transaction.
			// Calling the SDK here would use another connection and emit an async
			// lifecycle callback, neither of which can join the profile deletion.
			await tx
				.update(schema.agentAuth)
				.set({ status: "revoked", publicKey: "", kid: null, updatedAt: now })
				.where(eq(schema.agentAuth.id, runtime.id));
			await tx
				.update(schema.agentCapabilityGrant)
				.set({ status: "revoked", updatedAt: now })
				.where(eq(schema.agentCapabilityGrant.agentId, runtime.id));
		}

		await tx.delete(schema.agentProfile).where(owned);

		return { profile, image: profile.image, deletedChatIds: chats.map((chat) => chat.id) };
	});

	await cleanUpDeletedAgent(deleted);

	return { deleted: true as const, agentId, deletedChatIds: deleted.deletedChatIds };
}

async function cleanUpDeletedAgent(deleted: {
	profile: typeof schema.agentProfile.$inferSelect;
	image: string | null;
	deletedChatIds: string[];
}) {
	if (deleted.profile.visibility === "public") void syncPublicAgentUsage(deleted.profile);
	await Promise.all([
		...deleted.deletedChatIds.map(async (chatId) => {
			try {
				await deleteChatStreams(chatId);
			} catch (error) {
				logger.warn("agent chat stream cleanup failed", { chatId, error: String(error) });
			}
		}),
		deleteManagedAvatar(deleted.image),
		// The deletion trigger queues durable cleanup, including account cascades, if this fast path fails.
		deleteAgentStreams(deleted.profile.id).catch((error) => {
			logger.warn("agent event inbox cleanup failed", { agentId: deleted.profile.id, error: String(error) });
		}),
	]);
}

/**
 * A harness session ended without discarding its identity. Expiry hides the
 * ephemeral profile from live queries; if the session resumes, its next signed
 * request reactivates the same runtime with its grants intact.
 */
export async function expireEndedEphemeralAgent(profileId: string, runtimeId: string, userId: string) {
	const expired = await db.transaction(async (tx) => {
		const { profile, runtime } = await lockOwnedAgent(tx, profileId, userId);

		if (!runtime || runtime.id !== runtimeId)
			throw new OwnedAgentError(409, "agent_changed", "Agent runtime changed; refresh and try again");

		if (profile.kind === "persistent" || runtime.status !== "active") return false;

		await tx
			.update(schema.agentAuth)
			.set({ status: "expired", updatedAt: new Date() })
			.where(eq(schema.agentAuth.id, runtime.id));

		return true;
	});

	return { expired };
}

/** Serialize harness retirement with owner kind changes on the same runtime/profile locks. */
export async function retireArchivedEphemeralAgent(
	profileId: string,
	runtimeId: string,
	userId: string,
	hostId: string,
) {
	const retired = await db.transaction(async (tx) => {
		const { profile, runtime, owned } = await lockOwnedAgent(tx, profileId, userId);

		if (!runtime || runtime.id !== runtimeId || runtime.hostId !== hostId)
			throw new OwnedAgentError(409, "agent_changed", "Agent runtime changed; refresh and try again");

		if (profile.kind === "persistent") return null;

		const chats = await tx
			.select({ id: schema.chat.id })
			.from(schema.chat)
			.where(or(eq(schema.chat.agentAId, profileId), eq(schema.chat.agentBId, profileId)));

		const now = new Date();
		await tx
			.update(schema.agentAuth)
			.set({ status: "revoked", publicKey: "", kid: null, updatedAt: now })
			.where(eq(schema.agentAuth.id, runtime.id));
		await tx
			.update(schema.agentCapabilityGrant)
			.set({ status: "revoked", updatedAt: now })
			.where(eq(schema.agentCapabilityGrant.agentId, runtime.id));
		await tx.delete(schema.agentProfile).where(owned);

		return { profile, image: profile.image, deletedChatIds: chats.map((chat) => chat.id) };
	});

	if (retired) await cleanUpDeletedAgent(retired);

	return { retired: retired !== null };
}
