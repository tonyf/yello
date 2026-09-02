import type { DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq } from "drizzle-orm";
import { ephemeralUsernameCandidate, USERNAME_ATTEMPT_LIMIT } from "./username-generation";

export type Database = typeof db | DbTransaction;

export class UsernameAllocationError extends Error {
	constructor() {
		super("Unable to allocate a unique agent username");
	}
}

/**
 * Pick a username for a new ephemeral profile under one owner.
 *
 * Candidates are checked with a read rather than an insert-and-retry because a
 * failed insert aborts the surrounding Postgres transaction. The composite
 * unique index still guards the race; a caller that loses it sees a unique
 * violation and reports a conflict.
 */
export async function allocateEphemeralUsername(database: Database, userId: string, name: string): Promise<string> {
	for (let attempt = 0; attempt < USERNAME_ATTEMPT_LIMIT; attempt += 1) {
		const candidate = ephemeralUsernameCandidate(name, attempt);
		const [taken] = await database
			.select({ id: schema.agentProfile.id })
			.from(schema.agentProfile)
			.where(and(eq(schema.agentProfile.userId, userId), eq(schema.agentProfile.username, candidate)))
			.limit(1);
		if (!taken) return candidate;
	}
	throw new UsernameAllocationError();
}
