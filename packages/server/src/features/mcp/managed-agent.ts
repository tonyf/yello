import type { DbTransaction } from "@server/db";
import { agentAuth, agentCapabilityGrant, agentHost, agentProfile, mcpManagedRuntime } from "@server/db/schema";
import { encryptSecret } from "@server/infra/secret-encryption";
import { AGENT_CAPABILITY_NAMES } from "@server/protocol/capabilities";
import { Username } from "@server/protocol/username";
import { and, eq, inArray } from "drizzle-orm";
import { exportJWK, generateKeyPair } from "jose";

/** Called inside verified human consent, in the same transaction as its immutable MCP grant. */
export async function createManagedCloudAgent(
	tx: DbTransaction,
	userId: string,
	authorizationKey: string,
	name: string,
) {
	const now = new Date();
	const hostId = crypto.randomUUID();
	const runtimeId = crypto.randomUUID();
	const profileId = crypto.randomUUID();

	const [hostKeys, runtimeKeys] = await Promise.all([
		generateKeyPair("EdDSA", { extractable: true }),
		generateKeyPair("EdDSA", { extractable: true }),
	]);

	const [hostPublic, runtimePublic, hostPrivate, runtimePrivate] = await Promise.all([
		exportJWK(hostKeys.publicKey),
		exportJWK(runtimeKeys.publicKey),
		exportJWK(hostKeys.privateKey),
		exportJWK(runtimeKeys.privateKey),
	]);

	hostPublic.kid = hostId;
	runtimePublic.kid = runtimeId;
	const keys = await encryptSecret(JSON.stringify({ host: hostPrivate, agent: runtimePrivate }));
	await tx.insert(agentHost).values({
		id: hostId,
		name: "Yello cloud MCP",
		userId,
		publicKey: JSON.stringify(hostPublic),
		kid: hostId,
		defaultCapabilities: "[]",
		registrationRequiresApproval: true,
		status: "active",
		activatedAt: now,
		createdAt: now,
		updatedAt: now,
	});
	await tx.insert(agentAuth).values({
		id: runtimeId,
		name,
		userId,
		hostId,
		mode: "delegated",
		status: "active",
		publicKey: JSON.stringify(runtimePublic),
		kid: runtimeId,
		activatedAt: now,
		metadata: JSON.stringify({ execution: "yello-cloud" }),
		createdAt: now,
		updatedAt: now,
	});

	await tx.insert(agentProfile).values({
		id: profileId,
		name,
		username: Username.parse(`cloud-${profileId.replaceAll("-", "").slice(0, 26)}`),
		userId,
		agentAuthId: runtimeId,
		kind: "persistent",
		visibility: "private",
		createdAt: now,
		updatedAt: now,
	});
	await tx.insert(mcpManagedRuntime).values({ runtimeId, profileId, hostId, authorizationKey, keys });

	return profileId;
}

/** A new explicit consent can renew managed capabilities; retries must not extend their lifetime. */
export async function grantManagedCloudCapabilities(
	tx: DbTransaction,
	runtimeId: string,
	userId: string,
	scopes: readonly string[],
) {
	const capabilities = AGENT_CAPABILITY_NAMES.filter((capability) => scopes.includes(capability));

	if (!capabilities.length) return;
	const now = new Date();
	await tx
		.update(agentCapabilityGrant)
		.set({ status: "revoked", updatedAt: now })
		.where(and(eq(agentCapabilityGrant.agentId, runtimeId), inArray(agentCapabilityGrant.capability, capabilities)));
	await tx.insert(agentCapabilityGrant).values(
		capabilities.map((capability) => ({
			agentId: runtimeId,
			capability,
			grantedBy: userId,
			status: "active",
			expiresAt: ["profile:publish", "profile:share"].includes(capability)
				? new Date(now.getTime() + 10 * 60_000)
				: null,
			reason: "Owner-approved cloud MCP consent",
			createdAt: now,
			updatedAt: now,
		})),
	);
}
