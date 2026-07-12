import * as v from "valibot";

export const MAX_PAGE_SIZE = 100;

const PositiveIntegerString = v.pipe(v.string(), v.regex(/^[1-9]\d*$/, "must be a positive integer"));

export const PaginationQueryFields = {
	page: v.optional(PositiveIntegerString),
	pageSize: v.optional(
		v.pipe(
			PositiveIntegerString,
			v.check((value) => Number(value) <= MAX_PAGE_SIZE, `must be at most ${MAX_PAGE_SIZE}`),
		),
	),
};
