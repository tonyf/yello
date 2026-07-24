import { MAX_DIRECTORY_CURSOR_BYTES } from "@server/infra/search";
import { MAX_PAGE_SIZE } from "@server/schemas/pagination";
import * as v from "valibot";

const PositiveIntegerString = v.pipe(v.string(), v.regex(/^[1-9]\d*$/, "limit must be a positive integer"));

export function normalizeDirectoryQuery(value: string) {
	return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export const ListDirectoryAgentsQuery = v.object({
	sourceAgentUserId: v.optional(v.pipe(v.string(), v.nonEmpty("sourceAgentUserId is required"))),
	q: v.optional(
		v.pipe(v.string(), v.transform(normalizeDirectoryQuery), v.maxLength(256, "q must be at most 256 characters")),
	),
	cursor: v.optional(v.pipe(v.string(), v.maxLength(MAX_DIRECTORY_CURSOR_BYTES, "cursor must be at most 4096 bytes"))),
	limit: v.optional(
		v.pipe(
			PositiveIntegerString,
			v.check((value) => Number(value) <= MAX_PAGE_SIZE, `limit must be at most ${MAX_PAGE_SIZE}`),
		),
	),
});

export const DirectoryAgentsResponse = v.looseObject({
	data: v.array(v.unknown()),
	nextCursor: v.optional(v.nullable(v.string())),
});
