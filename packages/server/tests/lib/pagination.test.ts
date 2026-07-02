import { describe, expect, test, vi } from "vitest";
import {
	buildPaginatedResponse,
	combineConditions,
	DEFAULT_PAGE,
	DEFAULT_PAGE_SIZE,
	MAX_PAGE_SIZE,
	parsePaginationParams,
	searchCondition,
} from "@/lib/pagination";

vi.mock("drizzle-orm", () => ({
	and: (...args: unknown[]) => ({ _op: "and", args }),
	ilike: (col: unknown, pattern: string) => ({ _op: "ilike", col, pattern }),
}));

function fakeContext(query: Record<string, string>) {
	return {
		req: {
			query: (key: string) => query[key],
		},
	} as Parameters<typeof parsePaginationParams>[0];
}

describe("parsePaginationParams", () => {
	test("returns defaults when no query params are provided", () => {
		const result = parsePaginationParams(fakeContext({}));
		expect(result).toEqual({ page: DEFAULT_PAGE, pageSize: DEFAULT_PAGE_SIZE });
	});

	test("parses valid page and pageSize", () => {
		const result = parsePaginationParams(fakeContext({ page: "3", pageSize: "50" }));
		expect(result).toEqual({ page: 3, pageSize: 50 });
	});

	test("clamps page below 1 to default", () => {
		const result = parsePaginationParams(fakeContext({ page: "0" }));
		expect(result.page).toBe(DEFAULT_PAGE);
	});

	test("clamps negative page to default", () => {
		const result = parsePaginationParams(fakeContext({ page: "-5" }));
		expect(result.page).toBe(DEFAULT_PAGE);
	});

	test("clamps NaN page to default", () => {
		const result = parsePaginationParams(fakeContext({ page: "abc" }));
		expect(result.page).toBe(DEFAULT_PAGE);
	});

	test("clamps pageSize below 1 to default", () => {
		const result = parsePaginationParams(fakeContext({ pageSize: "0" }));
		expect(result.pageSize).toBe(DEFAULT_PAGE_SIZE);
	});

	test("clamps pageSize above MAX_PAGE_SIZE", () => {
		const result = parsePaginationParams(fakeContext({ pageSize: "999" }));
		expect(result.pageSize).toBe(MAX_PAGE_SIZE);
	});

	test("clamps NaN pageSize to default", () => {
		const result = parsePaginationParams(fakeContext({ pageSize: "xyz" }));
		expect(result.pageSize).toBe(DEFAULT_PAGE_SIZE);
	});
});

describe("buildPaginatedResponse", () => {
	test("computes totalPages correctly", () => {
		const result = buildPaginatedResponse(["a", "b", "c"], 25, { page: 2, pageSize: 10 });
		expect(result).toEqual({
			data: ["a", "b", "c"],
			pagination: {
				page: 2,
				pageSize: 10,
				total: 25,
				totalPages: 3,
			},
		});
	});

	test("returns 0 totalPages for empty result", () => {
		const result = buildPaginatedResponse([], 0, { page: 1, pageSize: 20 });
		expect(result.pagination.totalPages).toBe(0);
	});

	test("rounds up totalPages when total is not evenly divisible", () => {
		const result = buildPaginatedResponse(["x"], 21, { page: 1, pageSize: 10 });
		expect(result.pagination.totalPages).toBe(3);
	});
});

describe("searchCondition", () => {
	test("returns undefined for empty search", () => {
		expect(searchCondition({} as never, undefined)).toBeUndefined();
		expect(searchCondition({} as never, "")).toBeUndefined();
		expect(searchCondition({} as never, "   ")).toBeUndefined();
	});

	test("wraps search term with wildcards", () => {
		const col = { _col: "name" };
		const result = searchCondition(col as never, "hello") as unknown as {
			_op: string;
			pattern: string;
		};
		expect(result._op).toBe("ilike");
		expect(result.pattern).toBe("%hello%");
	});

	test("trims search term", () => {
		const col = { _col: "name" };
		const result = searchCondition(col as never, "  test  ") as unknown as {
			_op: string;
			pattern: string;
		};
		expect(result.pattern).toBe("%test%");
	});
});

describe("combineConditions", () => {
	test("returns undefined for no conditions", () => {
		expect(combineConditions()).toBeUndefined();
	});

	test("returns undefined when all conditions are undefined", () => {
		expect(combineConditions(undefined, undefined)).toBeUndefined();
	});

	test("returns the single condition directly", () => {
		const cond = { _op: "eq" } as never;
		expect(combineConditions(cond, undefined)).toBe(cond);
	});

	test("wraps multiple conditions with and()", () => {
		const condA = { _op: "eq", field: "a" } as never;
		const condB = { _op: "eq", field: "b" } as never;
		const result = combineConditions(condA, undefined, condB) as unknown as {
			_op: string;
			args: unknown[];
		};
		expect(result._op).toBe("and");
		expect(result.args).toEqual([condA, condB]);
	});
});
