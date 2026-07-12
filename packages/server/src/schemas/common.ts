import * as v from "valibot";

export const IdParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
});
