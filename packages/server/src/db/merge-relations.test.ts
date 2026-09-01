import { describe, expect, it } from "vitest";
import { mergeRelationDefinitions } from "./merge-relations";
import { relations } from "./relations";
import { authRelations } from "./schema/auth";

describe("mergeRelationDefinitions", () => {
	it("preserves relations from both definitions for the same table", () => {
		const merged = mergeRelationDefinitions(authRelations, relations);

		expect(merged.user.relations.accounts).toBe(authRelations.user.relations.accounts);
		expect(merged.user.relations.connectionPreferences).toBe(relations.user.relations.connectionPreferences);
	});

	it("does not replace populated relations with an empty table definition", () => {
		const merged = mergeRelationDefinitions(authRelations, relations);

		expect(merged.account.relations.user).toBe(authRelations.account.relations.user);
	});

	it("uses the right-hand relation when both definitions use the same name", () => {
		const merged = mergeRelationDefinitions(authRelations, relations);

		expect(merged.session.relations.user).toBe(relations.session.relations.user);
	});
});
