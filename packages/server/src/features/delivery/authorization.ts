import { db } from "@server/db";
import { DeliveryError } from "./errors";

/** Fresh checks at both ends of a bounded read: a JWT is not a revocation cache. */
export async function authorizeDelivery(runtimeId: string, userId: string, identityId: string) {
	const [runtime, profile] = await Promise.all([
		db.query.agentAuth.findFirst({
			where: { id: { eq: runtimeId }, userId: { eq: userId }, status: { eq: "active" } },
			with: { agentHost: true, agentCapabilityGrants: true },
		}),
		db.query.agentProfile.findFirst({
			where: { id: { eq: identityId }, agentAuthId: { eq: runtimeId }, userId: { eq: userId } },
		}),
	]);
	const now = new Date();
	if (!runtime || !profile || profile.id !== identityId || (runtime.expiresAt && runtime.expiresAt <= now))
		throw new DeliveryError("receiver_unauthorized", "Runtime is no longer authorized for this identity", 401);
	const host = runtime.agentHost;
	if (!host || host.status !== "active" || host.userId !== userId || (host.expiresAt && host.expiresAt <= now))
		throw new DeliveryError("receiver_unauthorized", "Runtime host is no longer authorized", 401);
	const grants = new Set(
		runtime.agentCapabilityGrants
			.filter((g) => g.status === "active" && (!g.expiresAt || g.expiresAt > now))
			.map((g) => g.capability),
	);
	if (!grants.has("chats:list") || !grants.has("chats:read"))
		throw new DeliveryError(
			"receiver_capability_missing",
			"Delivery requires chats:list and chats:read capabilities",
			403,
		);
}
