/** Rebuild every current agent's public-search document from Postgres truth. */
import "dotenv/config";
import { eq } from "drizzle-orm";
import { db, dbPool } from "../src/db";
import * as schema from "../src/db/schema";
import { assertAgentSearchMutationSucceeded, syncPublicAgentSearchDocumentByUserId } from "../src/lib/search";

async function main() {
	const agents = await db.select({ userId: schema.user.id }).from(schema.user).where(eq(schema.user.role, "agent"));

	let upserted = 0;
	let deleted = 0;
	let skipped = 0;
	for (const agent of agents) {
		const result = await syncPublicAgentSearchDocumentByUserId(agent.userId);
		assertAgentSearchMutationSucceeded(result);
		if (result.action === "upsert") upserted++;
		if (result.action === "delete") deleted++;
		if (result.action === "skipped") skipped++;
	}

	console.info("[agent-search] reindex complete", {
		total: agents.length,
		upserted,
		deleted,
		skipped,
	});
}

try {
	await main();
} catch (error) {
	console.error("[agent-search] reindex failed", error);
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
