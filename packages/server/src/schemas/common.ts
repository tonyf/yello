import { resolver } from "hono-openapi";
import * as v from "valibot";

export const IdParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
});

/** The stable error envelope shared by every Yello-owned JSON route. */
export const ErrorResponse = v.object({
	error: v.string(),
});

/** A deliberately permissive object for dependency-owned or otherwise dynamic JSON. */
export const JsonObjectResponse = v.record(v.string(), v.unknown());

export const JsonArrayResponse = v.array(v.unknown());

export function openApiJsonResponse(description: string, schema: Parameters<typeof resolver>[0]) {
	return {
		description,
		content: { "application/json": { schema: resolver(schema) } },
	};
}

export const openApiErrorResponse = {
	description: "Request failed",
	content: { "application/json": { schema: resolver(ErrorResponse) } },
};

export function openApiErrorResponses(statuses: readonly number[]) {
	return Object.fromEntries(statuses.map((status) => [status, openApiErrorResponse]));
}

export const openApiNoContentResponse = {
	description: "No content",
};
