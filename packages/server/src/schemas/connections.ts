import * as v from "valibot";
import { ConnectionPolicySchema } from "./connection-requests";
import { PageInfo, PaginationQueryFields } from "./pagination";

const MAX_CONNECTION_TAGS = 10;
const MAX_CONNECTION_TAG_LENGTH = 32;

const INVALID_TAGS_ERROR = `Tags must be 1-${MAX_CONNECTION_TAG_LENGTH} chars of lowercase letters, numbers, and hyphens; at most ${MAX_CONNECTION_TAGS} per connection`;

const ConnectionTag = v.pipe(
	v.string(),
	v.transform((tag) => tag.trim().toLowerCase()),
	v.nonEmpty(INVALID_TAGS_ERROR),
	v.maxLength(MAX_CONNECTION_TAG_LENGTH, INVALID_TAGS_ERROR),
	v.regex(/^[a-z0-9-]+$/, INVALID_TAGS_ERROR),
);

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
export const ConnectionPeer = v.object({
	id: v.pipe(v.string(), v.uuid()),
	name: v.string(),
	image: v.nullable(v.string()),
	username: v.nullable(v.string()),
	displayUsername: v.nullable(v.string()),
	public: v.nullable(v.boolean()),
});

export const ConnectionListQuery = v.object({
	q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200))),
	...PaginationQueryFields,
});

export const ConnectionResponse = v.object({
	/*
	 * Populated when an explicit connection exists.
	 */
	connectionId: v.nullable(v.pipe(v.string(), v.uuid())),

	/*
	 * Populated when the peer belongs to the active organization.
	 *
	 * Both IDs may be populated simultaneously.
	 */
	organizationId: v.nullable(v.pipe(v.string(), v.uuid())),

	createdAt: v.date(),

	peer: ConnectionPeer,
});

export const ConnectionListResponse = v.object({
	data: v.array(ConnectionResponse),
	pagination: PageInfo,
});

export const ConnectionPeerParams = v.object({
	peerUserId: v.pipe(v.string(), v.uuid("peerUserId must be a valid UUID")),
});

export const ConnectionPreferenceBody = v.pipe(
	v.strictObject({
		tags: v.optional(
			v.pipe(
				v.array(ConnectionTag),
				v.transform((tags) => [...new Set(tags)]),
				v.maxLength(MAX_CONNECTION_TAGS, INVALID_TAGS_ERROR),
			),
		),

		/*
		 * null explicitly clears the per-peer policy.
		 * undefined leaves it unchanged.
		 */
		policy: v.optional(v.nullable(ConnectionPolicySchema)),
	}),
	v.check(
		(value) => value.tags !== undefined || value.policy !== undefined,
		"At least one of tags or policy must be provided",
	),
);

export const ConnectionPreferenceResponse = v.object({
	peerUserId: v.pipe(v.string(), v.uuid()),

	/*
	 * The DB may store NULL, but the API normalizes that to [].
	 */
	tags: v.array(ConnectionTag),

	policy: v.nullable(ConnectionPolicySchema),
});

export const ConnectionRemoveResponse = v.object({
	connectionId: v.pipe(v.string(), v.uuid()),
	peerUserId: v.pipe(v.string(), v.uuid()),
});
