import { and, ilike, type SQL } from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";
import type { Context } from "hono";

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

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

export function parsePaginationParams(c: Context): PaginationParams {
	const rawPage = c.req.query("page");
	const rawPageSize = c.req.query("pageSize");

	let page = rawPage ? Number.parseInt(rawPage, 10) : DEFAULT_PAGE;
	let pageSize = rawPageSize ? Number.parseInt(rawPageSize, 10) : DEFAULT_PAGE_SIZE;

	if (Number.isNaN(page) || page < 1) page = DEFAULT_PAGE;
	if (Number.isNaN(pageSize) || pageSize < 1) pageSize = DEFAULT_PAGE_SIZE;
	if (pageSize > MAX_PAGE_SIZE) pageSize = MAX_PAGE_SIZE;

	return { page, pageSize };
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

/** Escape SQL LIKE meta-characters so user input is matched literally. */
function escapeLikePattern(value: string): string {
	return value.replace(/[%_\\]/g, (ch) => `\\${ch}`);
}

export function searchCondition(column: Parameters<typeof ilike>[0], search: string | undefined): SQL | undefined {
	if (!search?.trim()) return undefined;
	return ilike(column, `%${escapeLikePattern(search.trim())}%`);
}

export function combineConditions(...conditions: (SQL | undefined)[]): SQL | undefined {
	const valid = conditions.filter(Boolean) as SQL[];
	if (valid.length === 0) return undefined;
	if (valid.length === 1) return valid[0];
	return and(...valid);
}
