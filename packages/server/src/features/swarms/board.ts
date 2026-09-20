import type { DbTransaction, db } from "@server/db";
import * as s from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import { requirePiiReport, resolveCategoryModes } from "@server/features/data-sharing/pii";
import { redactPiiSpans, type PiiReport, type ReportedPiiSpan } from "@yellobook/privacy";
import { MODEL_ONLY_PII_CATEGORIES, PII_CATEGORIES, type PiiCategory } from "@yellobook/privacy/policy";
import { and, eq, inArray } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

export type BoardCaller = { userId: string; agentId: string | null };

type Database = typeof db | DbTransaction;

export function boardError(status: 403 | 404 | 409, error: string, message: string): never {
	throw new HTTPException(status, { res: Response.json({ error, message }, { status }) });
}

/** All board mutations lock the swarm, also serializing against removal and ending. */
export async function boardAccess(tx: Database, swarmId: string, caller: BoardCaller, write = false) {
	const [swarm] = await tx
		.select()
		.from(s.swarm)
		.where(eq(s.swarm.id, swarmId))
		.for(write ? "update" : "share");

	if (!swarm) boardError(404, "swarm_not_found", "Swarm not found");

	const members = await tx
		.select({ agentId: s.agentProfile.id, userId: s.agentProfile.userId })
		.from(s.swarmMember)
		.innerJoin(s.agentProfile, eq(s.agentProfile.id, s.swarmMember.agentProfileId))
		.leftJoin(s.agentAuth, eq(s.agentAuth.id, s.agentProfile.agentAuthId))
		.where(and(eq(s.swarmMember.swarmId, swarmId), eq(s.swarmMember.status, "active"), liveAgentProfileCondition()));

	const allowed = caller.agentId
		? members.some((m) => m.agentId === caller.agentId)
		: swarm.ownerUserId === caller.userId || members.some((m) => m.userId === caller.userId);

	if (!allowed) boardError(404, "swarm_not_found", "Swarm board is available only to participants");

	if (write && swarm.status !== "active") boardError(409, "swarm_ended", "Swarm has ended");

	return { swarm, members, audience: [...new Set([swarm.ownerUserId, ...members.map((m) => m.userId)])] };
}

export async function boardAuthor(tx: Database, caller: BoardCaller) {
	const [owner] = await tx
		.select({ name: s.user.name, username: s.user.username })
		.from(s.user)
		.where(eq(s.user.id, caller.userId));

	if (!caller.agentId) return owner?.username ? `@${owner.username}` : (owner?.name ?? "Member");

	const [agent] = await tx
		.select({ username: s.agentProfile.username })
		.from(s.agentProfile)
		.where(eq(s.agentProfile.id, caller.agentId));

	return `${owner?.username}/${agent?.username}`;
}

/** Enforce audience access for everyone and directional sharing policies for agents. */
export async function boardContent(
	tx: Database,
	body: string,
	report: PiiReport | undefined,
	caller: BoardCaller,
	audience: string[],
) {
	const spans = caller.agentId ? await requirePiiReport(body, report) : [];
	const peers = audience.filter((id) => id !== caller.userId);

	if (!peers.length) return body;
	const context = await loadVisibilityContext([caller.userId, ...peers], tx);

	if (
		peers.some(
			(userId) => !canViewResource(context, caller.userId, { userId, visibility: "public", organizationId: null }),
		)
	) {
		boardError(
			409,
			"swarm_connection_required",
			"An approved connection or shared organization is required with each participant's owner before publishing.",
		);
	}

	// Human-written content is deliberate sharing. Only agents require local PII checks.
	if (!caller.agentId) return body;

	const preferences = await tx
		.select()
		.from(s.connectionPreference)
		.where(and(eq(s.connectionPreference.userId, caller.userId), inArray(s.connectionPreference.peerUserId, peers)));

	const redact = new Set<PiiCategory>();

	for (const peer of peers) {
		const policy = preferences.find((p) => p.peerUserId === peer)?.policy ?? null;

		const modes = boardPolicyModes(spans, policy);

		for (const category of PII_CATEGORIES) if (modes[category] === "redact") redact.add(category);
	}

	return redactPiiSpans(body, spans, [...redact]);
}

export async function notifyBoard(
	tx: Database,
	access: Awaited<ReturnType<typeof boardAccess>>,
	caller: BoardCaller,
	kind: "post" | "reply" | "brief",
	actor: string,
	postId: string | null = null,
	audience = access.audience,
) {
	const recipients: Array<{ userId: string; agentId: string | null }> = [
		...audience.map((userId) => ({ userId, agentId: null })),
		...access.members.flatMap((m) => (audience.includes(m.userId) ? [{ userId: m.userId, agentId: m.agentId }] : [])),
	];

	const rows = recipients.flatMap((r) =>
		r.userId !== caller.userId || r.agentId !== caller.agentId
			? [
					{
						swarmId: access.swarm.id,
						recipientUserId: r.userId,
						recipientAgentId: r.agentId,
						kind,
						actor,
						postId,
					},
				]
			: [],
	);

	if (rows.length) await tx.insert(s.swarmNotification).values(rows);

	return rows.flatMap((r) => (r.recipientAgentId ? [{ userId: r.recipientUserId, agentId: r.recipientAgentId }] : []));
}

function boardPolicyModes(spans: ReportedPiiSpan[], policy: typeof s.connectionPreference.$inferSelect.policy | null) {
	if (policy?.rules?.communication?.instructions?.text.trim()) {
		boardError(
			409,
			"swarm_review_required",
			"Your connection instructions require review. Ask your owner to publish this update.",
		);
	}

	const modes = resolveCategoryModes(null, policy);

	if (MODEL_ONLY_PII_CATEGORIES.some((category) => modes[category] === "redact")) {
		boardError(
			409,
			"swarm_review_required",
			"This connection requires review of personal information. Ask your owner to review and publish the update.",
		);
	}

	const blocked = PII_CATEGORIES.filter((category) => modes[category] === "deny" || modes[category] === "ask");

	if (spans.some((span) => blocked.includes(span.category))) {
		boardError(
			409,
			"swarm_sharing_restricted",
			"This update contains information that a connection policy restricts. Remove it before publishing to the swarm.",
		);
	}

	return modes;
}
