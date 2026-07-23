import { PaginationQueryFields } from "@server/schemas/pagination";
import * as v from "valibot";

export const ListAgentsQuery = v.object({
	...PaginationQueryFields,
});

const OwnerResponse = v.looseObject({
	type: v.string(),
});

const OwnerScopeAgentResponse = v.looseObject({
	userId: v.string(),
	name: v.string(),
	username: v.nullable(v.string()),
	description: v.nullable(v.string()),
	image: v.nullable(v.string()),
	isPublic: v.nullable(v.boolean()),
	canManage: v.boolean(),
	callerRelation: v.picklist(["managed", "self", "same_owner"]),
	handle: v.nullable(v.string()),
	agentAuthId: v.nullable(v.string()),
	createdAt: v.string(),
	teamId: v.nullable(v.string()),
	owner: v.nullable(OwnerResponse),
	ownerHandle: v.nullable(v.string()),
});

export const ListAgentsResponse = v.object({
	data: v.array(OwnerScopeAgentResponse),
	pagination: v.looseObject({
		page: v.number(),
		pageSize: v.number(),
		total: v.number(),
		totalPages: v.number(),
	}),
});
