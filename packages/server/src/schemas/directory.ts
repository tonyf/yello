import * as v from "valibot";
import { PaginationQueryFields } from "@/schemas/pagination";

export function normalizeDirectoryQuery(value: string) {
	return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export const ListDirectoryQuery = v.object({
	...PaginationQueryFields,
	q: v.optional(
		v.pipe(v.string(), v.transform(normalizeDirectoryQuery), v.maxLength(256, "q must be at most 256 characters")),
	),
});
