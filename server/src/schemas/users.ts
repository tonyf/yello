import * as v from "valibot";

export const UserIdParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
});
