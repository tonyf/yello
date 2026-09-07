import { expect, test } from "vitest";
import { databasePoolOptions } from "./pool-options";

test("serializes only PGlite endpoints or explicitly identified PGlite servers", () => {
	for (const host of ["postgres.yello.dev.localhost", "branch.postgres.yello.dev.localhost"]) {
		expect(databasePoolOptions(`postgres://postgres@${host}/yello`, false)).toEqual({ max: 1 });
	}
	for (const host of ["postgres:5432", "127.0.0.1:5432", "localhost:5432", "database.example.test"]) {
		expect(databasePoolOptions(`postgres://postgres@${host}/yello`, false)).toEqual({});
	}
	expect(databasePoolOptions("postgres://postgres@127.0.0.1:55555/yello", true)).toEqual({ max: 1 });
});
