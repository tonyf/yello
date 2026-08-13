import * as v from "valibot";

export const ForbiddenResponse = v.looseObject({
	error: v.string(),
	code: v.optional(v.string()),
});
