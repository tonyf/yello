import type { TableRelationalConfig, TablesRelationalConfig } from "drizzle-orm";

type MergeTableRelations<Left extends TableRelationalConfig, Right extends TableRelationalConfig> = Omit<
	Left,
	keyof Right
> &
	Omit<Right, "relations"> & {
		relations: Omit<Left["relations"], keyof Right["relations"]> & Right["relations"];
	};

export type MergedRelationDefinitions<Left extends TablesRelationalConfig, Right extends TablesRelationalConfig> = {
	[Key in keyof Left | keyof Right]: Key extends keyof Right
		? Key extends keyof Left
			? MergeTableRelations<Left[Key], Right[Key]>
			: Right[Key]
		: Key extends keyof Left
			? Left[Key]
			: never;
};

/**
 * Merge two Drizzle relation configurations without replacing all relations
 * for tables that occur in both configurations. Relation names from `right`
 * take precedence when both configurations define the same name.
 */
export function mergeRelationDefinitions<
	const Left extends TablesRelationalConfig,
	const Right extends TablesRelationalConfig,
>(left: Left, right: Right): MergedRelationDefinitions<Left, Right> {
	const merged: TablesRelationalConfig = { ...left };

	for (const [tableName, rightTable] of Object.entries(right)) {
		const leftTable = merged[tableName];
		merged[tableName] = leftTable
			? {
					...leftTable,
					...rightTable,
					relations: {
						...leftTable.relations,
						...rightTable.relations,
					},
				}
			: rightTable;
	}

	// SAFETY: The loop preserves left-only tables and overlays every right table and relation, matching the mapped type.
	return merged as MergedRelationDefinitions<Left, Right>;
}
