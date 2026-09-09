import { createHash, randomBytes } from "node:crypto";
import { type DbTransaction, db } from "@server/db";
import { agentProfile, agentPublicationRequest, user } from "@server/db/schema";
import { requirePublicAgentCapacity, syncPublicAgentUsage } from "@server/features/billing";
import { getWebUrl } from "@server/infra/portless";
import { and, eq } from "drizzle-orm";
import { lockOwnedAgent, OwnedAgentError } from "./owned-agent-management";

const lifetimeMs = 10 * 60 * 1000;
export const publicationInterval = 5;
const hashCode = (code: string) => createHash("sha256").update(code.replaceAll("-", "").toUpperCase()).digest("hex");
const failure = (code: string, message: string) => new OwnedAgentError(409, code, message);

type Target = { profileId: string; runtimeId: string; userId: string };
async function lockTarget(tx: DbTransaction, target: Target) {
	const locked = await lockOwnedAgent(tx, target.profileId, target.userId);
	if (
		locked.profile.agentAuthId !== target.runtimeId ||
		locked.runtime?.status !== "active" ||
		(locked.runtime.expiresAt && locked.runtime.expiresAt <= new Date())
	)
		throw failure("publication_target_changed", "The agent runtime changed or expired. Restart publication.");
	return locked;
}
function assertRequestCurrent(
	request: typeof agentPublicationRequest.$inferSelect,
	profile: typeof agentProfile.$inferSelect,
) {
	if (request.expiresAt <= new Date())
		throw failure("publication_approval_expired", "Publication approval expired. Run agent publish again.");
	if (request.profileVersion.getTime() !== profile.updatedAt.getTime() || request.runtimeId !== profile.agentAuthId)
		throw failure("publication_target_changed", "The profile or runtime changed. Restart publication.");
}
export async function startPublication(target: Target) {
	return db.transaction(async (tx) => {
		const { profile } = await lockTarget(tx, target);
		if (profile.visibility === "public") {
			const [owner] = await tx.select({ username: user.username }).from(user).where(eq(user.id, target.userId));
			return {
				alreadyPublic: true as const,
				profile,
				publicUrl: new URL(`/u/${owner?.username}/${profile.username}`, getWebUrl()).toString(),
			};
		}
		const code = randomBytes(8).toString("hex").toUpperCase().match(/.{4}/g)!.join("-");
		const expiresAt = new Date(Date.now() + lifetimeMs);
		// A new explicit attempt supersedes old approvals for this profile.
		await tx.delete(agentPublicationRequest).where(eq(agentPublicationRequest.profileId, profile.id));
		const [request] = await tx
			.insert(agentPublicationRequest)
			.values({ ...target, codeHash: hashCode(code), profileVersion: profile.updatedAt, expiresAt })
			.returning();
		if (!request) throw failure("publication_request_failed", "Could not create publication request.");
		const url = new URL("/device/publish", getWebUrl());
		url.searchParams.set("request", request.id);
		const verificationUri = url.toString();
		url.searchParams.set("code", code);
		return {
			alreadyPublic: false as const,
			requestId: request.id,
			userCode: code,
			verificationUri,
			verificationUriComplete: url.toString(),
			expiresIn: lifetimeMs / 1000,
			expiresAt: expiresAt.toISOString(),
			interval: publicationInterval,
		};
	});
}
export async function publicationStatus(target: Target, requestId: string) {
	const [request] = await db
		.select()
		.from(agentPublicationRequest)
		.where(
			and(
				eq(agentPublicationRequest.id, requestId),
				eq(agentPublicationRequest.profileId, target.profileId),
				eq(agentPublicationRequest.runtimeId, target.runtimeId),
				eq(agentPublicationRequest.userId, target.userId),
			),
		);
	if (!request) throw new OwnedAgentError(404, "publication_request_not_found", "Publication request not found.");
	const [profile] = await db.select().from(agentProfile).where(eq(agentProfile.id, target.profileId));
	if (!profile) throw new OwnedAgentError(404, "agent_not_found", "Agent not found.");
	assertRequestCurrent(request, profile);
	return {
		requestId,
		status: request.status,
		expiresAt: request.expiresAt.toISOString(),
		interval: publicationInterval,
	};
}
async function ownerRequest(tx: DbTransaction, requestId: string, code: string, ownerId: string) {
	const [request] = await tx
		.select()
		.from(agentPublicationRequest)
		.where(
			and(
				eq(agentPublicationRequest.id, requestId),
				eq(agentPublicationRequest.userId, ownerId),
				eq(agentPublicationRequest.codeHash, hashCode(code)),
			),
		);
	if (!request)
		throw new OwnedAgentError(
			404,
			"publication_request_not_found",
			"Publication request not found for this account and code.",
		);
	const { profile } = await lockTarget(tx, request);
	const [current] = await tx
		.select()
		.from(agentPublicationRequest)
		.where(eq(agentPublicationRequest.id, requestId))
		.for("update");
	if (!current) throw new OwnedAgentError(404, "publication_request_not_found", "Publication request was replaced.");
	assertRequestCurrent(current, profile);
	return { request: current, profile };
}
export async function inspectPublicationApproval(requestId: string, code: string, ownerId: string) {
	return db.transaction(async (tx) => {
		const { request, profile } = await ownerRequest(tx, requestId, code, ownerId);
		const [owner] = await tx.select({ username: user.username }).from(user).where(eq(user.id, ownerId));
		return {
			requestId,
			status: request.status,
			expiresAt: request.expiresAt.toISOString(),
			profile: {
				id: profile.id,
				name: profile.name,
				handle: `${owner?.username}/${profile.username}`,
				runtimeId: request.runtimeId,
			},
		};
	});
}
export async function decidePublication(requestId: string, code: string, ownerId: string, action: "approve" | "deny") {
	return db.transaction(async (tx) => {
		const { request } = await ownerRequest(tx, requestId, code, ownerId);
		if (request.status !== "pending")
			throw failure("publication_request_resolved", "This publication request has already been resolved.");
		const status = action === "approve" ? "approved" : "denied";
		await tx.update(agentPublicationRequest).set({ status }).where(eq(agentPublicationRequest.id, requestId));
		return { requestId, status };
	});
}
export async function publishApproved(target: Target, requestId: string) {
	const result = await db.transaction(async (tx) => {
		const { profile, runtime, owned } = await lockTarget(tx, target);
		if (profile.visibility === "public") return { changed: false, profile };
		const [request] = await tx
			.select()
			.from(agentPublicationRequest)
			.where(
				and(
					eq(agentPublicationRequest.id, requestId),
					eq(agentPublicationRequest.profileId, profile.id),
					eq(agentPublicationRequest.runtimeId, target.runtimeId),
					eq(agentPublicationRequest.userId, target.userId),
				),
			)
			.for("update");
		if (!request)
			throw failure("publication_approval_required", "A fresh owner-approved publication request is required.");
		assertRequestCurrent(request, profile);
		if (request.status !== "approved")
			throw failure("publication_approval_required", "Owner approval is required before publishing.");
		await requirePublicAgentCapacity(tx, profile);
		// Billing lookups may wait: approval and runtime expiry must still hold at commit.
		assertRequestCurrent(request, profile);
		if (runtime?.expiresAt && runtime.expiresAt <= new Date())
			throw failure("publication_target_changed", "The agent runtime expired. Restart publication.");
		const [updated] = await tx
			.update(agentProfile)
			.set({ visibility: "public", updatedAt: new Date() })
			.where(owned)
			.returning();
		if (!updated) throw new OwnedAgentError(404, "agent_not_found", "Agent not found.");
		await tx
			.update(agentPublicationRequest)
			.set({ status: "consumed" })
			.where(eq(agentPublicationRequest.id, requestId));
		return { changed: true, profile: updated };
	});
	if (result.changed) void syncPublicAgentUsage(result.profile);
	return result;
}
