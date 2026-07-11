export const YELLO_67_CUTOVER_MIGRATION_TIME = 1_783_009_937_986;
export const YELLO_67_WRAPPER_MARKER = '{"dissolved":true,"yelloMigration":"YELLO-67-personal-wrapper-v1"}';

export type MigrationQuery = (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;

export function requiresYello67Maintenance(input: {
	isManagedDeployment: boolean;
	cutoverApplied: boolean;
	hasLegacyData: boolean;
}) {
	return input.isManagedDeployment && !input.cutoverApplied && input.hasLegacyData;
}

export async function prepareYello67LegacyWrappers(query: MigrationQuery) {
	await query("BEGIN");
	try {
		const marked = (await query(
			`UPDATE "organization" o
			 SET "metadata" = $1
			 WHERE o."metadata" IS NULL
				AND EXISTS (
					SELECT 1
					FROM "member" m
					JOIN "user" owner_user ON owner_user."id" = m."user_id"
					WHERE m."organization_id" = o."id"
						AND 'owner' = ANY(string_to_array(replace(m."role", ' ', ''), ','))
						AND owner_user."role" IS DISTINCT FROM 'agent'
						AND lower(owner_user."username") = lower(o."slug")
				)
			 RETURNING o."id", o."slug"`,
			[YELLO_67_WRAPPER_MARKER],
		)) as Array<{ id: string; slug: string }>;
		const unresolved = (await query(
			`SELECT DISTINCT o."id", o."slug"
			 FROM "organization" o
			 JOIN "user" u ON lower(u."username") = lower(o."slug")
			 WHERE o."metadata" IS DISTINCT FROM $1
			 ORDER BY o."id"`,
			[YELLO_67_WRAPPER_MARKER],
		)) as Array<{ id: string; slug: string }>;
		if (unresolved.length > 0) {
			throw new Error(
				`YELLO-67 found ambiguous user/org handle collisions that were not default wrappers: ${unresolved
					.map((row) => `${row.id} (@${row.slug})`)
					.join(", ")}. Resolve or explicitly mark them before retrying.`,
			);
		}
		await query("COMMIT");
		return marked;
	} catch (error) {
		await query("ROLLBACK");
		throw error;
	}
}
