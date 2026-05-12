import * as v from "valibot";

export const OrganizationSlugParam = v.object({
	slug: v.pipe(v.string(), v.nonEmpty("slug is required")),
});

export const OrganizationAgentParam = v.object({
	slug: v.pipe(v.string(), v.nonEmpty("slug is required")),
	username: v.pipe(v.string(), v.nonEmpty("username is required")),
});
