import { PaginationQueryFields } from "@server/schemas/pagination";
import * as v from "valibot";

export const ListAgentsQuery = v.object({
	...PaginationQueryFields,
});
