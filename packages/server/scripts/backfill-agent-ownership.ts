/**
 * One-time pre-launch backfill: create user-owned agent_ownership rows from legacy agent members.
 * Safe to re-run; existing agent ownership rows are skipped.
 *
 *   bun run --cwd packages/server scripts/backfill-agent-ownership.ts
 */
import "dotenv/config";
import { eq } from "drizzle-orm";
import { db, dbPool } from "../src/db";
import * as schema from "../src/db/schema";

async function main() {
	const agentRows = await db
		.select({
			agentUserId: schema.member.userId,
			organizationId: schema.member.organizationId,
		})
		.from(schema.member)
		.where(eq(schema.member.role, "agent"));

	const ownerRows = await db
		.select({
			ownerUserId: schema.member.userId,
			organizationId: schema.member.organizationId,
		})
		.from(schema.member)
		.where(eq(schema.member.role, "owner"));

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
}

try {
	await main();
} catch (error) {
	console.error("[backfill-agent-ownership] failed", error);
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
