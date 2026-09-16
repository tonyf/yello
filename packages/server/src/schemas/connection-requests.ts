import { z } from "zod";
import { PageInfo, PaginationQueryFields } from "./common";
import { PiiModes } from "./permissions";

const ConnectionInstructionsSchema = z.object({
	mode: z.literal("review"),
	text: z.string().max(4000),
});

export const ConnectionPolicySchema = z.object({
	version: z.literal(1),
	rules: z
		.object({
			communication: z
				.object({
					pii: z
						.object({
							modes: PiiModes.optional(),
						})
						.optional(),
					instructions: ConnectionInstructionsSchema.optional(),
				})
				.optional(),
		})
		.optional(),
});

export type ConnectionPolicy = z.infer<typeof ConnectionPolicySchema>;

const Timestamp = z.iso.datetime({ offset: true });

const ConnectionRequestStatus = z.enum(["pending_send_approval", "pending", "accepted", "rejected", "send_denied"]);

const ConnectionRequestUser = z.object({
	id: z.uuid(),
	username: z.string().nullable(),
	name: z.string(),
	image: z.string().nullable(),
});

const ProposedByAgent = z.object({
	id: z.uuid(),
	username: z.string(),
	name: z.string(),
});

/*
 * List
 */

export const ConnectionRequestListQuery = z
	.object({
		direction: z.enum(["incoming", "outgoing"]).default("incoming"),
		status: ConnectionRequestStatus.optional(),
		scope: z.enum(["active", "all"]).default("all"),
		order: z.enum(["created", "activity"]).default("created"),
		cursor: z.string().max(4096).optional(),
		...PaginationQueryFields,
	})
	.refine(({ order, cursor, page }) => (order === "activity" ? page === 1 : !cursor), {
		message: "Activity order uses cursors; created order uses page numbers.",
	});

const ConnectionRequestRow = z.object({
	id: z.uuid(),

	fromUser: ConnectionRequestUser,
	toUser: ConnectionRequestUser,

	proposedByAgent: ProposedByAgent.nullable(),

	reason: z.string().nullable(),

	status: ConnectionRequestStatus,

	createdAt: Timestamp,
	sendApprovedAt: Timestamp.nullable(),
	sendDeniedAt: Timestamp.nullable(),
	acceptedAt: Timestamp.nullable(),
	rejectedAt: Timestamp.nullable(),
});

const IncomingConnectionRequestRow = ConnectionRequestRow.extend({
	direction: z.literal("incoming"),
});

const OutgoingConnectionRequestRow = ConnectionRequestRow.extend({
	direction: z.literal("outgoing"),
	policy: ConnectionPolicySchema.nullable(),
});

export const ConnectionRequestListResponse = z.object({
	data: z.array(z.discriminatedUnion("direction", [IncomingConnectionRequestRow, OutgoingConnectionRequestRow])),
	pagination: PageInfo.extend({ nextCursor: z.string().nullable().optional() }),
});

/*
 * Create
 */

export const ConnectionRequestLookupParams = z.strictObject({
	username: z.string().min(1, "username is required"),
});

export const ConnectionRequestLookupResponse = z.object({
	profile: z.object({
		userId: z.uuid(),
		username: z.string(),
		name: z.string(),
		image: z.string().nullable(),
		bio: z.string().nullable(),
	}),
});

export const CreateConnectionRequestBody = z.strictObject({
	username: z.string().min(1),
	reason: z.string().max(1000).optional(),
	policy: ConnectionPolicySchema.optional(),
});

export const CreateConnectionRequestResponse = z.object({
	id: z.uuid(),

	fromUserId: z.uuid(),
	toUserId: z.uuid(),

	proposedByAgentId: z.uuid().nullable(),

	reason: z.string().nullable(),
	policy: ConnectionPolicySchema.nullable(),

	status: z.enum(["pending_send_approval", "pending"]),

	createdAt: Timestamp,
	sendApprovedAt: Timestamp.nullable(),
});

/*
 * Actions
 */

export const ConnectionRequestIdParams = z.object({
	id: z.uuid(),
});

export const ConnectionRequestActionBody = z.strictObject({
	action: z.enum(["accept", "reject", "approve_send", "deny_send"]),
	policy: ConnectionPolicySchema.optional(),
});

export const ConnectionRequestActionResponse = z.object({
	id: z.uuid(),
	status: ConnectionRequestStatus,
});

/*
 * Delete
 */

export const DeleteConnectionRequestResponse = z.object({
	deleted: z.literal(true),
});
