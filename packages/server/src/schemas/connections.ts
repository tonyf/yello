import { z } from "zod";
import { PageInfo, PaginationQueryFields } from "./common";
import { ConnectionPolicySchema } from "./connection-requests";

const MAX_CONNECTION_TAGS = 10;

const MAX_CONNECTION_TAG_LENGTH = 32;

const INVALID_TAGS_ERROR = `Tags must be 1-${MAX_CONNECTION_TAG_LENGTH} chars of lowercase letters, numbers, and hyphens; at most ${MAX_CONNECTION_TAGS} per connection`;

const ConnectionTag = z
	.string()
	.trim()
	.toLowerCase()
	.min(1, INVALID_TAGS_ERROR)
	.max(MAX_CONNECTION_TAG_LENGTH, INVALID_TAGS_ERROR)
	.regex(/^[a-z0-9-]+$/, INVALID_TAGS_ERROR);

/*
 * Deliberately public subset of the user table.
 *
 * Do not expose fields such as:
 * - email
 * - emailVerified
 * - role
 * - banned
 * - banReason
 * - banExpires
 */
export const ConnectionPeer = z.object({
	id: z.uuid(),
	name: z.string(),
	image: z.string().nullable(),
	username: z.string().nullable(),
	displayUsername: z.string().nullable(),
	public: z.boolean().nullable(),
});

export const ConnectionListQuery = z.object({
	q: z.string().trim().max(200).optional(),
	sourceAgentId: z.uuid().optional(),
	scope: z.enum(["all", "direct"]).default("all"),
	...PaginationQueryFields,
});

export const ConnectionResponse = z.object({
	/*
	 * Populated when an explicit connection exists.
	 */
	connectionId: z.uuid().nullable(),

	/*
	 * Populated when the peer belongs to the active organization.
	 *
	 * Both IDs may be populated simultaneously.
	 */
	organizationId: z.uuid().nullable(),
	organizationRole: z.string().nullable(),

	/*
	 * True when the caller and peer belong to at least one of the same
	 * organizations, independent of the caller's active organization.
	 */
	hasSharedOrganization: z.boolean(),

	createdAt: z.date(),
	canStartCrossOwnerChat: z.boolean(),

	peer: ConnectionPeer,
});

export const ConnectionListResponse = z.object({
	data: z.array(ConnectionResponse),
	pagination: PageInfo,
});

const MAX_ELIGIBILITY_PEERS = 100;

export const ConnectionEligibilityBody = z.strictObject({
	sourceAgentId: z.uuid(),
	peerUserIds: z
		.array(z.uuid())
		.min(1)
		.max(MAX_ELIGIBILITY_PEERS)
		.transform((ids) => [...new Set(ids)]),
});

export const ConnectionEligibilityResponse = z.object({
	data: z.array(
		z.object({
			peerUserId: z.uuid(),
			canStartCrossOwnerChat: z.boolean(),
		}),
	),
});

export const ConnectionPeerParams = z.object({
	peerUserId: z.uuid("peerUserId must be a valid UUID"),
});

export const ConnectionPreferenceBody = z
	.strictObject({
		tags: z
			.array(ConnectionTag)
			.transform((tags) => [...new Set(tags)])
			.refine((tags) => tags.length <= MAX_CONNECTION_TAGS, INVALID_TAGS_ERROR)
			.optional(),

		/*
		 * null explicitly clears the per-peer policy.
		 * undefined leaves it unchanged.
		 */
		policy: ConnectionPolicySchema.nullable().optional(),
	})
	.refine((value) => value.tags !== undefined || value.policy !== undefined, {
		message: "At least one of tags or policy must be provided",
	});

export const ConnectionPreferenceResponse = z.object({
	peerUserId: z.uuid(),

	/*
	 * The DB may store NULL, but the API normalizes that to [].
	 */
	tags: z.array(ConnectionTag),

	policy: ConnectionPolicySchema.nullable(),
});

export const ConnectionRemoveResponse = z.object({
	connectionId: z.uuid(),
	peerUserId: z.uuid(),
});
