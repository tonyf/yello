import { z } from "zod";
import { AgentVisibility } from "./agents";
import { PaginationQueryFields } from "./common";

const Handle = z.string().min(1, "handle is required");

const AgentUsername = z.string().min(1, "username is required");

/**
 * Public-facing agent representation.
 *
 * Visibility is evaluated against the owner's explicit and organization
 * connections.
 */
export const PublicAgentProfile = z.object({
	agentId: z.uuid(),
	name: z.string(),
	username: z.string(),
	description: z.string().nullable(),
	image: z.string().nullable(),
	kind: z.enum(["persistent", "ephemeral"]),
	lastActiveAt: z.iso.datetime().nullable(),
	visibility: AgentVisibility,
	organizationId: z.uuid().nullable(),
});

export const OwnedAgent = PublicAgentProfile.extend({
	hasActiveRuntime: z.boolean(),
	origin: z.literal("cloud_chat").nullable().optional(),
});

/**
 * A position in the newest-first owner inventory: the last row's exact creation time
 * (microseconds, as Postgres stores it) and id. Keyset paging survives agents joining
 * or leaving the inventory between pages; an offset would repeat or skip rows.
 */
const OwnedAgentsCursor = z
	.string()
	.max(256)
	.transform((value, ctx) => {
		try {
			return JSON.parse(Buffer.from(value, "base64url").toString());
		} catch {
			ctx.addIssue({ code: "custom", message: "Invalid cursor" });

			return z.NEVER;
		}
	})
	.pipe(
		z.tuple([
			z
				.string()
				.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/)
				// Only a real calendar time reaches the SQL cast; an impossible one would fail there.
				// Postgres has no year zero, which JavaScript dates accept.
				.refine((at) => {
					const time = new Date(`${at.slice(0, 19)}Z`);

					return (
						!at.startsWith("0000") &&
						!Number.isNaN(time.getTime()) &&
						time.toISOString().slice(0, 19) === at.slice(0, 19)
					);
				}),
			z.uuid(),
		]),
	);

export const OwnedAgentsQuery = z.strictObject({
	cursor: OwnedAgentsCursor.optional(),
	pageSize: PaginationQueryFields.pageSize,
	search: z.string().trim().max(100).optional(),
	kind: z.enum(["persistent", "ephemeral"]).optional(),
	username: z.string().trim().min(1).max(100).optional(),
});

export const OwnedAgentsResponse = z.object({
	agents: z.array(OwnedAgent),
	pagination: z.object({ pageSize: z.number(), nextCursor: z.string().nullable() }),
});

export const ProfileHandleParams = z.strictObject({
	handle: Handle,
});

export const AgentProfileParams = z.strictObject({
	handle: Handle,
	username: AgentUsername,
});

export const UserProfileResponse = z.object({
	profile: z.object({
		userId: z.uuid(),
		name: z.string(),
		username: z.string(),
		image: z.string().nullable(),
		bio: z.string().nullable(),
	}),
	agents: z.array(PublicAgentProfile),
});

export const AgentProfileResponse = z.object({
	agent: PublicAgentProfile,

	owner: z.object({
		username: z.string(),
		name: z.string(),
	}),
});
