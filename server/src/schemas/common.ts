import * as v from "valibot";

export const OrgIdQuery = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId is required")),
});

export const IdParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
});
