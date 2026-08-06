import * as v from "valibot";

// Query params arrive as strings (hono-openapi never coerces); defaults are the
// pre-transform inputs and the transforms emit numbers.
export const PaginationQueryFields = {
	page: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1)), "1"),
	pageSize: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1), v.maxValue(100)), "20"),
};

/** Cursorless page envelope used by list responses that only report continuation. */
export const PageInfo = v.object({
	page: v.number(),
	pageSize: v.number(),
	hasMore: v.boolean(),
});

/** Page envelope with totals, for clients that iterate by totalPages. */
export const TotalsPageInfo = v.object({
	page: v.number(),
	pageSize: v.number(),
	total: v.number(),
	totalPages: v.number(),
});
