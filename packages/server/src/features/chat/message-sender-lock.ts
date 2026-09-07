import { dbPool } from "@server/db";
import { mergeRelationDefinitions } from "@server/db/merge-relations";
import { relations } from "@server/db/relations";
import { authRelations } from "@server/db/schema/auth";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";

/** Keep same-key sends serialized across the preparation commit and S2 append. */
export async function withChatSendLock<T>(
	key: string,
	run: (database: ReturnType<typeof createDatabase>) => Promise<T>,
): Promise<T> {
	const connection = await dbPool.reserve();
	const database = createDatabase(connection);
	try {
		await database.execute(sql`select pg_advisory_lock(hashtextextended(${key}, 0))`);
		return await run(database);
	} finally {
		await releaseConnection(database, connection, key);
	}
}

async function releaseConnection(
	database: ReturnType<typeof createDatabase>,
	connection: Awaited<ReturnType<typeof dbPool.reserve>>,
	key: string,
) {
	try {
		await database.execute(sql`select pg_advisory_unlock(hashtextextended(${key}, 0))`);
	} catch (error) {
		// Never return a possibly locked session to the pool.
		await connection.close({ timeout: 0 });
		throw error;
	} finally {
		connection.release();
	}
}

function createDatabase(client: Awaited<ReturnType<typeof dbPool.reserve>>) {
	return drizzle({ client, relations: mergeRelationDefinitions(authRelations, relations) });
}
