import { isModelOnlyPiiCategory, PII_CATEGORIES, PII_MODES, type PiiCategory } from "@yellobook/core/pii-patterns";
import * as v from "valibot";
import { PageInfo, PaginationQueryFields } from "./pagination";

const TIER_2_MODE_MESSAGE = "person, address, and date PII categories only support allow or redact modes";

function hasOnlyAllowedTier2Modes(modes: Record<string, string>): boolean {
	return Object.entries(modes).every(
		([category, mode]) => !isModelOnlyPiiCategory(category as PiiCategory) || mode === "allow" || mode === "redact",
	);
}

const PiiModes = v.pipe(
	v.record(v.picklist(PII_CATEGORIES), v.picklist(PII_MODES)),
	v.check(hasOnlyAllowedTier2Modes, TIER_2_MODE_MESSAGE),
);

const ConnectionInstructionsSchema = v.object({
	mode: v.literal("review"),
	text: v.pipe(v.string(), v.maxLength(4000)),
});
export const ConnectionPolicySchema = v.object({
	version: v.literal(1),
	rules: v.optional(
		v.object({
			communication: v.optional(
				v.object({
					pii: v.optional(
						v.object({
							modes: v.optional(PiiModes),
						}),
					),
					instructions: v.optional(ConnectionInstructionsSchema),
				}),
			),
		}),
	),
});

export type ConnectionPolicy = v.InferOutput<typeof ConnectionPolicySchema>;

const Timestamp = v.pipe(v.string(), v.isoTimestamp());

const ConnectionRequestStatus = v.picklist(["pending_send_approval", "pending", "accepted", "rejected", "send_denied"]);

const ConnectionRequestUser = v.object({
	id: v.pipe(v.string(), v.uuid()),
	username: v.nullable(v.string()),
	name: v.string(),
	image: v.nullable(v.string()),
});

const ProposedByAgent = v.object({
	id: v.pipe(v.string(), v.uuid()),
	username: v.string(),
	name: v.string(),
});

/*
 * List
 */

export const ConnectionRequestListQuery = v.object({
	direction: v.optional(v.picklist(["incoming", "outgoing"]), "incoming"),
	...PaginationQueryFields,
});

const ConnectionRequestRow = v.object({
	id: v.pipe(v.string(), v.uuid()),

	direction: v.picklist(["incoming", "outgoing"]),

	fromUser: ConnectionRequestUser,
	toUser: ConnectionRequestUser,

	proposedByAgent: v.nullable(ProposedByAgent),

	reason: v.nullable(v.string()),
	policy: v.nullable(ConnectionPolicySchema),

	status: ConnectionRequestStatus,

	createdAt: Timestamp,
	sendApprovedAt: v.nullable(Timestamp),
	sendDeniedAt: v.nullable(Timestamp),
	acceptedAt: v.nullable(Timestamp),
	rejectedAt: v.nullable(Timestamp),
});

export const ConnectionRequestListResponse = v.object({
	data: v.array(ConnectionRequestRow),
	pagination: PageInfo,
});

/*
 * Create
 */

export const CreateConnectionRequestBody = v.strictObject({
	username: v.pipe(v.string(), v.nonEmpty()),
	reason: v.optional(v.pipe(v.string(), v.maxLength(1000))),
	policy: v.optional(ConnectionPolicySchema),
});

export const CreateConnectionRequestResponse = v.object({
	id: v.pipe(v.string(), v.uuid()),

	fromUserId: v.pipe(v.string(), v.uuid()),
	toUserId: v.pipe(v.string(), v.uuid()),

	proposedByAgentId: v.nullable(v.pipe(v.string(), v.uuid())),

	reason: v.nullable(v.string()),
	policy: v.nullable(ConnectionPolicySchema),

	status: v.picklist(["pending_send_approval", "pending"]),

	createdAt: Timestamp,
	sendApprovedAt: v.nullable(Timestamp),
});

/*
 * Actions
 */

export const ConnectionRequestIdParams = v.object({
	id: v.pipe(v.string(), v.uuid()),
});

export const ConnectionRequestActionBody = v.strictObject({
	action: v.picklist(["accept", "reject", "approve_send", "deny_send"]),
	policy: v.optional(ConnectionPolicySchema),
});

export const ConnectionRequestActionResponse = v.object({
	id: v.pipe(v.string(), v.uuid()),
	status: ConnectionRequestStatus,
});

/*
 * Delete
 */

export const DeleteConnectionRequestResponse = v.object({
	deleted: v.literal(true),
});
