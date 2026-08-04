import * as v from "valibot";
import { AgentProfileCard } from "./profiles";

export const ContactPolicySchema = v.object({
	version: v.number(),
	rules: v.looseObject({}),
});

export const ContactRow = v.object({
	id: v.string(),
	contactAgentId: v.string(),
	tags: v.array(v.string()),
	available: v.boolean(),
	createdAt: v.pipe(v.string(), v.isoTimestamp()),
	policy: ContactPolicySchema,
	peer: v.nullable(
		v.object({
			...AgentProfileCard.entries,
			handle: v.string(),
			owner: v.object({
				handle: v.string(),
				name: v.string(),
			}),
		}),
	),
});

export const ContactListResponse = v.object({
	data: v.array(ContactRow),
	pagination: v.object({
		page: v.number(),
		pageSize: v.number(),
		hasMore: v.boolean(),
	}),
});

export const ContactTagsResponse = v.object({
	id: v.string(),
	tags: v.array(v.string()),
});

export const ContactRemoveResponse = v.object({
	removed: v.boolean(),
	revokedGrantCount: v.number(),
});
