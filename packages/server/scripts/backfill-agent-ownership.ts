/**
 * One-time pre-launch backfill: create user-owned agent_ownership rows from legacy agent members.
 * Safe to re-run; existing agent ownership rows are skipped.
 *
 *   bun run --cwd packages/server scripts/backfill-agent-ownership.ts
 */
import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { db, dbPool } from "../src/db";
import * as schema from "../src/db/schema";

function splitRoles(role: string) {
	return role
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
}

function parseMetadata(metadata: string | null) {
	if (!metadata) {
		return {};
	}
	try {
		const parsed = JSON.parse(metadata) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

async function main() {
	const memberOwnershipRows = await db
		.select({
			id: schema.member.id,
			agentUserId: schema.member.userId,
			organizationId: schema.member.organizationId,
			role: schema.member.role,
		})
		.from(schema.member);
	const agentRows = memberOwnershipRows.filter((row) => splitRoles(row.role).includes("agent"));

	const ownerRows = memberOwnershipRows
		.filter((row) => splitRoles(row.role).includes("owner"))
		.map((row) => ({ ownerUserId: row.agentUserId, organizationId: row.organizationId }));

	const ownerByOrg = new Map<string, string>();
	for (const owner of ownerRows) {
		if (!ownerByOrg.has(owner.organizationId)) {
			ownerByOrg.set(owner.organizationId, owner.ownerUserId);
		}
	}

	let inserted = 0;
	let alreadyOwned = 0;
	let missingOwner = 0;

	for (const agent of agentRows) {
		const ownerUserId = ownerByOrg.get(agent.organizationId);
		if (!ownerUserId) {
			missingOwner++;
			continue;
		}

		const rows = await db
			.insert(schema.agentOwnership)
			.values({
				id: crypto.randomUUID(),
				agentUserId: agent.agentUserId,
				ownerType: "user",
				ownerUserId,
				createdByUserId: ownerUserId,
			})
			.onConflictDoNothing({ target: schema.agentOwnership.agentUserId })
			.returning({ id: schema.agentOwnership.id });

		if (rows.length === 0) {
			alreadyOwned++;
		} else {
			inserted++;
		}
	}

	console.info(
		`[backfill-agent-ownership] scanned ${agentRows.length} agent members; inserted ${inserted}; already owned ${alreadyOwned}; missing owner ${missingOwner}.`,
	);
	if (missingOwner > 0) {
		throw new Error(`Cannot complete ownership backfill: ${missingOwner} legacy agents have no organization owner`);
	}

	const orgRows = await db
		.select({
			id: schema.organization.id,
			slug: schema.organization.slug,
			metadata: schema.organization.metadata,
		})
		.from(schema.organization);
	const memberRows = await db
		.select({
			organizationId: schema.member.organizationId,
			userId: schema.member.userId,
			role: schema.member.role,
			username: schema.user.username,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId));
	type MemberRow = (typeof memberRows)[number];
	const membersByOrg = new Map<string, MemberRow[]>();
	for (const member of memberRows) {
		const members = membersByOrg.get(member.organizationId) ?? [];
		members.push(member);
		membersByOrg.set(member.organizationId, members);
	}

	let dissolved = 0;
	for (const org of orgRows) {
		const members = membersByOrg.get(org.id) ?? [];
		const hasLegacyAgent = members.some((member) => splitRoles(member.role).includes("agent"));
		if (!hasLegacyAgent) {
			continue;
		}

		const existingMetadata = parseMetadata(org.metadata);
		if ((existingMetadata as { dissolved?: unknown }).dissolved === true) {
			continue;
		}

		await db
			.update(schema.organization)
			.set({ metadata: JSON.stringify({ ...existingMetadata, dissolved: true }) })
			.where(eq(schema.organization.id, org.id));
		dissolved++;
	}

	console.info(`[backfill-agent-ownership] tombstoned ${dissolved} legacy wrapper organizations.`);

	if (agentRows.length > 0) {
		await db.delete(schema.member).where(
			inArray(
				schema.member.id,
				agentRows.map((row) => row.id),
			),
		);
	}
	console.info(`[backfill-agent-ownership] removed ${agentRows.length} legacy agent memberships.`);
}

try {
	await main();
} catch (error) {
	console.error("[backfill-agent-ownership] failed", error);
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
