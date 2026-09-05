import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { toJsonb } from "./jsonb";

describe("toJsonb", () => {
	it("binds objects as JSON strings instead of object coercions", () => {
		const query = new PgDialect().sqlToQuery(
			toJsonb({
				version: 1,
				rules: {
					communication: {},
				},
			}),
		);

		expect(query.sql).toBe("$1::text::jsonb");
		expect(query.params).toEqual(['{"version":1,"rules":{"communication":{}}}']);
	});
});
