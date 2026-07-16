import * as v from "valibot";
import { PaginationQueryFields } from "@/schemas/pagination";

export const ListAgentsQuery = v.object({
	...PaginationQueryFields,
});
