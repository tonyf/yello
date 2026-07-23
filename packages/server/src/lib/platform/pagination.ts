import { and, ilike, type SQL } from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;

export interface PaginationParams {
	page: number;
	pageSize: number;
}

export interface PaginatedResponse<T> {
	data: T[];
	pagination: {
		page: number;
		pageSize: number;
		total: number;
		totalPages: number;
	};
}

export function parsePaginationParams(input: { page?: string; pageSize?: string }): PaginationParams {
	return {
		page: Number(input.page ?? DEFAULT_PAGE),
		pageSize: Number(input.pageSize ?? DEFAULT_PAGE_SIZE),
	};
}

export function paginateQuery<T extends PgSelect>(qb: T, { page, pageSize }: PaginationParams) {
	return qb.limit(pageSize).offset((page - 1) * pageSize);
}

export function buildPaginatedResponse<T>(
	data: T[],
	total: number,
	{ page, pageSize }: PaginationParams,
): PaginatedResponse<T> {
	return {
		data,
		pagination: {
			page,
			pageSize,
			total,
			totalPages: Math.ceil(total / pageSize),
		},
	};
}

export function searchCondition(column: Parameters<typeof ilike>[0], search: string | undefined): SQL | undefined {
	if (!search?.trim()) return undefined;
	return ilike(column, `%${search.trim()}%`);
}

export function combineConditions(...conditions: (SQL | undefined)[]): SQL | undefined {
	const valid = conditions.filter(Boolean) as SQL[];
	if (valid.length === 0) return undefined;
	if (valid.length === 1) return valid[0];
	return and(...valid);
}
