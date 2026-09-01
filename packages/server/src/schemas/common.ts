import { z } from "zod";

export const PaginationQueryFields = {
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

export const PageInfo = z.object({
	page: z.number(),
	pageSize: z.number(),
	hasMore: z.boolean(),
});

export const ForbiddenResponse = z.looseObject({
	error: z.string(),
	code: z.string().optional(),
});
