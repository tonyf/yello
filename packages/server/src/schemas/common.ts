import * as v from "valibot";

export const PaginationQueryFields = {
	page: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1)), "1"),
	pageSize: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1), v.maxValue(100)), "20"),
};

export const PageInfo = v.object({
	page: v.number(),
	pageSize: v.number(),
	hasMore: v.boolean(),
});

export const ForbiddenResponse = v.looseObject({
	error: v.string(),
	code: v.optional(v.string()),
});
