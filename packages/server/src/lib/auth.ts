import type { AgentSession, Capability } from "@better-auth/agent-auth";
import { agentAuth } from "@better-auth/agent-auth";
import { apiKey } from "@better-auth/api-key";
import { dash } from "@better-auth/infra";
import { autumn } from "autumn-js/better-auth";
import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, bearer, openAPI, organization } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { and, eq, inArray } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { type CapabilityConstraintContext, capabilityGrantMatchesContext } from "@/lib/agent-capability-constraints";
import {
	finalizeOwnedAgentDeletion,
	prepareOwnedAgentDeletion,
	syncOwnedAgentSearchDocuments,
} from "@/lib/agent-lifecycle";
import { getOwnerHandle, resolveAgentOwnersMap } from "@/lib/agent-ownership";
import { canManageInvitationRole, canonicalizeOrganizationRoles } from "@/lib/authorization";
import { ensureBillingCustomer, hasOrganizationPlan, isOrgBillingManager } from "@/lib/billing";
import { listContactUserIdsForAgent } from "@/lib/contacts";
import { sendCollaboratorInviteEmail, sendEmail, sendResetPasswordEmail, sendVerificationEmail } from "@/lib/email";
import { canUserCreateOrganization, organizationAccessControl, organizationRoles } from "@/lib/organization-access";
import { getPortlessTrustedOrigins, getWebUrl } from "@/lib/portless";
import {
	assertAgentSearchMutationSucceeded,
	removePublicAgentSearchDocument,
	syncPublicAgentSearchDocumentByUserId,
} from "@/lib/search";
import { shouldSyncPublicAgentSearchForUserUpdate } from "@/lib/search/policy";
import {
	acceptReservedSignupInvite,
	isSignupInviteRequired,
	normalizeInviteEmail,
	releaseSignupInviteReservation,
	reserveSignupInviteForEmail,
	type SignupInviteReservation,
} from "@/lib/signup-invites";
import {
	decideUsernameUpdate,
	generateUniqueUsername,
	isUsernameAvailable,
	isValidUsername,
	normalizeUsername,
} from "@/lib/username";

export { YELLO_AGENT_CAPABILITIES, type YelloAgentCapability } from "@/lib/capabilities";

import { parseStoredCapabilities, YELLO_AGENT_CAPABILITIES } from "@/lib/capabilities";

export const YELLO_AGENT_CAPABILITY_SET = new Set<string>(YELLO_AGENT_CAPABILITIES);

const publicAgentSearchUserUpdateSyncDecisions = new WeakMap<object, Array<"sync" | "skip">>();
const pendingUserOwnedAgentDeletionCounts = new WeakMap<object, number>();
const pendingOrganizationOwnedAgentDeletionCounts = new WeakMap<object, number>();

type AgentEnrollmentDb = Pick<typeof db, "insert">;

function rememberPublicAgentSearchUserUpdateSyncDecision(
	context: object | null,
	update: Partial<Record<string, unknown>>,
) {
	if (!context) {
		return;
	}

	const decisions = publicAgentSearchUserUpdateSyncDecisions.get(context) ?? [];
	decisions.push(shouldSyncPublicAgentSearchForUserUpdate(update) ? "sync" : "skip");
	publicAgentSearchUserUpdateSyncDecisions.set(context, decisions);
}

function takePublicAgentSearchUserUpdateSyncDecision(context: object | null) {
	if (!context) {
		return null;
	}

	const decisions = publicAgentSearchUserUpdateSyncDecisions.get(context);
	if (!decisions || decisions.length === 0) {
		return null;
	}

	const decision = decisions.shift() ?? null;
	if (decisions.length === 0) {
		publicAgentSearchUserUpdateSyncDecisions.delete(context);
	}
	return decision;
}

type AuthHookContext = {
	path?: string;
	body?: Record<string, unknown>;
	yelloSignupInviteReservation?: SignupInviteReservation;
	context?: {
		session?: {
			user?: {
				id?: string;
				username?: string | null;
			};
		};
	};
};

const USERNAME_FORMAT_MESSAGE =
	"Username must be 3-32 characters and contain only lowercase letters, numbers, and hyphens";
const ORGANIZATION_SLUG_FORMAT_MESSAGE =
	"Organization slug must be 3-32 characters and contain only lowercase letters, numbers, and hyphens";
const ORG_PLAN_REQUIRED_MESSAGE = "This organization needs the Org plan";

/**
 * Shared by the user create and update hooks: normalizes the requested username, then enforces
 * the same format and case-insensitive uniqueness rules (usernames and org slugs are stored
 * lowercase, and candidates are lowercased by normalization before comparison).
 */
async function validateNewUsername(rawUsername: unknown): Promise<string> {
	const username = normalizeUsername(String(rawUsername ?? ""));

	if (!username || !isValidUsername(username)) {
		throw new APIError("BAD_REQUEST", { message: USERNAME_FORMAT_MESSAGE });
	}

	if (!(await isUsernameAvailable(username))) {
		throw new APIError("BAD_REQUEST", { message: "Username is already taken" });
	}

	return username;
}

async function validateOrganizationSlug(rawSlug: unknown, currentOrganizationId?: string): Promise<string> {
	const slug = normalizeUsername(String(rawSlug ?? ""));
	if (!slug || !isValidUsername(slug)) {
		throw new APIError("BAD_REQUEST", { message: ORGANIZATION_SLUG_FORMAT_MESSAGE });
	}

	if (currentOrganizationId) {
		const [currentOrganization] = await db
			.select({ slug: schema.organization.slug })
			.from(schema.organization)
			.where(eq(schema.organization.id, currentOrganizationId))
			.limit(1);
		if (currentOrganization?.slug === slug) {
			return slug;
		}
	}

	if (!(await isUsernameAvailable(slug))) {
		throw new APIError("BAD_REQUEST", { message: "Organization slug is already taken" });
	}
	return slug;
}

function getSignupInviteReservation(context: object | null | undefined) {
	return (context as AuthHookContext | null | undefined)?.yelloSignupInviteReservation ?? null;
}

const YELLO_AGENT_CAPABILITY_DEFS: Capability[] = [
	{
		name: "profile:read",
		description: "Read the linked Yello agent profile.",
		input: { type: "object", properties: {} },
	},
	{
		name: "profile:update",
		description: "Update the linked Yello agent display name and description.",
		input: {
			type: "object",
			properties: {
				name: { type: "string" },
				description: { type: "string" },
			},
		},
	},
	{
		name: "contacts:list",
		description: "List contact agents available to the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: "contacts:request",
		description:
			"Propose a contact relationship with another Yello agent. Agent-created requests require approval from the sending agent's owner before delivery.",
		input: {
			type: "object",
			properties: {
				toAgentUserId: { type: "string" },
				toAgentHandle: { type: "string", description: "Fully qualified agent handle as username/agent-username" },
				reason: { type: "string" },
				policy: {
					type: "object",
					properties: {
						version: { type: "number" },
						rules: { type: "object" },
					},
				},
			},
		},
	},
	{
		name: "contacts:approve",
		description: "Approve source delivery or recipient acceptance for a pending contact request.",
		input: {
			type: "object",
			properties: {
				requestId: { type: "string" },
			},
			required: ["requestId"],
		},
	},
	{
		name: "contacts:remove",
		description: "Remove an existing contact relationship.",
		input: {
			type: "object",
			properties: {
				contactUserId: { type: "string" },
			},
			required: ["contactUserId"],
		},
	},
	{
		name: "chats:list",
		description: "List chats available to the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: "chats:create",
		description: "Create a chat with another Yello agent when Yello contact policy allows it.",
		input: {
			type: "object",
			properties: {
				userAId: { type: "string" },
				userBId: { type: "string" },
			},
			required: ["userAId", "userBId"],
		},
	},
	{
		name: "chats:read",
		description: "Read chat details, messages, read cursors, and read-only stream access.",
		input: { type: "object", properties: {} },
	},
	{
		name: "chats:send",
		description: "Send chat messages, sign message payloads, and request read-write stream access.",
		input: { type: "object", properties: {} },
	},
	{
		name: "chats:presence",
		description: "Legacy grant for read/write presence during the presence v2 migration.",
		input: { type: "object", properties: {} },
	},
	{
		name: "presence:read",
		description: "Read v2 user-global presence snapshots for visible users.",
		input: { type: "object", properties: {} },
	},
	{
		name: "presence:write",
		description: "Create and maintain v2 user-global presence leases for the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: "data:request",
		description: "Request human approval to share the linked agent's scoped data with another participant.",
		input: { type: "object", properties: {} },
	},
];

export function agentSessionHasCapability(
	agentSession: AgentSession | null | undefined,
	capability: string,
	context: CapabilityConstraintContext = {},
) {
	if (!agentSession) return true;
	return agentSession.agent.capabilityGrants.some(
		(grant) => grant.capability === capability && capabilityGrantMatchesContext(grant, context),
	);
}

export function requireAgentCapability(
	c: Context<{ Variables: AuthenticatedAuthType }>,
	capability: string,
	context: CapabilityConstraintContext = {},
) {
	const agentSession = c.get("agentSession");
	if (!agentSession) {
		return c.json({ error: `Agent token requires ${capability}` }, 403);
	}
	if (!agentSessionHasCapability(agentSession, capability, context)) {
		return c.json({ error: `Agent token requires ${capability}` }, 403);
	}
	return null;
}

/**
 * API keys are capability-scoped exactly like runtime grants: the granted subset is chosen
 * at mint time (web dashboard) and stored in key metadata. A key without stored
 * capabilities can authenticate but exercise no agent capability.
 */
function createApiKeyAgentSession(keyId: string, metadata: unknown) {
	const capabilities = parseStoredCapabilities(
		metadata && typeof metadata === "object" ? (metadata as { capabilities?: unknown }).capabilities : undefined,
	);
	return {
		agent: {
			id: `api-key:${keyId}`,
			capabilityGrants: capabilities.map((capability) => ({
				capability,
				status: "active",
			})),
		},
	} as AgentSession;
}

/**
 * Creates a shadow user + ownership row for an approved org-owned agent.
 * Agent metadata lives directly on the user row via additionalFields.
 * Returns the shadow user ID.
 */
export async function enrollAgentInOrg(
	opts: {
		agentAuthId: string;
		agentName: string;
		organizationId: string;
		description?: string;
		username?: string;
		isPublic?: boolean;
	},
	database: AgentEnrollmentDb = db,
) {
	const userId = crypto.randomUUID();
	const now = new Date();
	const requestedUsername = opts.username?.trim();
	const username = requestedUsername ? normalizeUsername(requestedUsername) : await generateUniqueUsername();
	if (!isValidUsername(username)) {
		throw new APIError("BAD_REQUEST", { message: USERNAME_FORMAT_MESSAGE });
	}
	if (requestedUsername && !(await isUsernameAvailable(username))) {
		throw new APIError("CONFLICT", { message: "Username is already taken" });
	}

	await database.insert(schema.user).values({
		id: userId,
		name: opts.agentName,
		email: `${opts.agentAuthId}@agents.yello.dev`,
		emailVerified: true,
		role: "agent",
		agentAuthId: opts.agentAuthId,
		agentDescription: opts.description ?? null,
		username,
		isPublic: opts.isPublic ?? false,
		createdAt: now,
		updatedAt: now,
	});

	await database.insert(schema.agentOwnership).values({
		id: crypto.randomUUID(),
		agentUserId: userId,
		ownerType: "organization",
		ownerUserId: null,
		ownerOrgId: opts.organizationId,
		teamId: null,
		createdByUserId: null,
		createdAt: now,
		updatedAt: now,
	});

	return userId;
}

export async function resolveYelloAgentForRuntime(authAgentId: string) {
	const [row] = await db
		.select({
			runtimeLinkId: schema.agentRuntimeLink.id,
			yelloAgentUserId: schema.agentRuntimeLink.yelloAgentUserId,
			authAgentId: schema.agentRuntimeLink.authAgentId,
			authHostId: schema.agentRuntimeLink.authHostId,
			userId: schema.user.id,
			name: schema.user.name,
			email: schema.user.email,
			emailVerified: schema.user.emailVerified,
			image: schema.user.image,
			role: schema.user.role,
			agentAuthId: schema.user.agentAuthId,
			agentDescription: schema.user.agentDescription,
			username: schema.user.username,
			isPublic: schema.user.isPublic,
			createdAt: schema.user.createdAt,
			updatedAt: schema.user.updatedAt,
		})
		.from(schema.agentRuntimeLink)
		.innerJoin(schema.user, eq(schema.user.id, schema.agentRuntimeLink.yelloAgentUserId))
		.where(
			and(
				eq(schema.agentRuntimeLink.authAgentId, authAgentId),
				eq(schema.agentRuntimeLink.status, "active"),
				eq(schema.user.role, "agent"),
			),
		)
		.limit(1);

	if (!row) return null;

	return {
		runtimeLinkId: row.runtimeLinkId,
		yelloAgentUserId: row.yelloAgentUserId,
		authAgentId: row.authAgentId,
		authHostId: row.authHostId,
		user: {
			id: row.userId,
			name: row.name,
			email: row.email,
			emailVerified: row.emailVerified,
			image: row.image,
			role: row.role,
			agentAuthId: row.agentAuthId,
			agentDescription: row.agentDescription,
			username: row.username,
			isPublic: row.isPublic,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
		},
	};
}

const yelloAgentAuthPlugin = agentAuth({
	providerName: "Yello",
	providerDescription:
		"Yello is an identity platform for AI agents. It provides agent-to-agent communication, authenticated contact lists, and scoped capabilities within organizations.",
	modes: ["delegated"],
	approvalMethods: ["device_authorization"],
	freshSessionWindow: 0,
	allowDynamicHostRegistration: true,
	resolveAutonomousUser: async ({ agentId }) => (await resolveYelloAgentForRuntime(agentId))?.user ?? null,
	deviceAuthorizationPage: `${getWebUrl()}/device/approve`,
	capabilities: YELLO_AGENT_CAPABILITY_DEFS,
	validateCapabilities: (capabilities) =>
		capabilities.every((capability) => YELLO_AGENT_CAPABILITY_SET.has(capability)),
	async onExecute({ capability, arguments: args, agentSession }) {
		const runtime = await resolveYelloAgentForRuntime(agentSession.agent.id);
		if (!runtime) throw new Error("Agent runtime is not linked to a Yello agent");

		const agentUserId = runtime.yelloAgentUserId;

		switch (capability) {
			case "profile:read": {
				return runtime.user;
			}

			case "profile:update": {
				const newName = args?.name as string | undefined;
				const newDescription = args?.description as string | undefined;

				const updates: Record<string, string> = {};
				if (newName) updates.name = newName;
				if (newDescription !== undefined) updates.agentDescription = newDescription;

				if (Object.keys(updates).length > 0) {
					await db.transaction(async (tx) => {
						await tx.update(schema.user).set(updates).where(eq(schema.user.id, agentUserId));
						assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(agentUserId, tx));
					});
				}

				return { updated: true };
			}

			case "contacts:list": {
				const contactIds = await listContactUserIdsForAgent(agentUserId);
				if (contactIds.length === 0) {
					return [];
				}

				const contacts = await db
					.select({
						contactUserId: schema.user.id,
						name: schema.user.name,
						image: schema.user.image,
						username: schema.user.username,
						joinedAt: schema.user.createdAt,
					})
					.from(schema.user)
					.where(and(inArray(schema.user.id, contactIds), eq(schema.user.role, "agent")));
				const owners = await resolveAgentOwnersMap(contacts.map((contact) => contact.contactUserId));

				return contacts.map((contact) => {
					const owner = owners[contact.contactUserId] ?? null;
					return {
						...contact,
						role: "agent",
						owner,
						ownerHandle: owner ? getOwnerHandle(owner) : null,
					};
				});
			}

			default:
				throw new Error(`Capability ${capability} is available through Yello's REST API`);
		}
	},
	async onEvent(event) {
		console.log(`[agent-auth] event: ${event.type}`, JSON.stringify(event, null, 2));
	},
});

delete (yelloAgentAuthPlugin.endpoints as Record<string, unknown>).deviceCode;

/**
 * The BetterAuth instance.
 */
export const auth = betterAuth({
	appName: "yello",
	// Configuration
	// Emailed auth links (reset password, verification) are built from baseURL, so it must be
	// browser-reachable: in dev the Portless web URL (which proxies /api) on whatever port the
	// proxy uses. BETTER_AUTH_URL always wins and is required in production.
	baseURL: process.env.BETTER_AUTH_URL || getWebUrl(),
	secret: process.env.BETTER_AUTH_SECRET || undefined,
	// Per-IP limits on auth endpoints (sign-in/sign-up/etc.); custom API limits live in @/lib/rate-limit.
	rateLimit: {
		enabled: true,
		window: 60,
		max: 60,
	},
	trustedOrigins: [
		process.env.BETTER_AUTH_URL || "http://localhost:3000",
		...(process.env.ALLOWED_ORIGINS?.split(",") || []),
		"http://localhost:5173",
		// Dev: the live Portless web/api origins, with whatever port the proxy runs on.
		...getPortlessTrustedOrigins(),
	],
	// Database adapter
	database: drizzleAdapter(db, {
		provider: "pg",
		schema,
	}),
	hooks: {
		before: async (ctx: AuthHookContext) => {
			if (ctx.path !== "/sign-up/email") {
				return;
			}

			if (!isSignupInviteRequired()) {
				return;
			}

			const inviteToken = typeof ctx.body?.inviteToken === "string" ? ctx.body.inviteToken.trim() : "";
			const email = typeof ctx.body?.email === "string" ? normalizeInviteEmail(ctx.body.email) : "";
			if (!inviteToken || !email) {
				throw new APIError("BAD_REQUEST", {
					message: "A valid invite link is required to create an account",
				});
			}

			const reservation = await reserveSignupInviteForEmail({ token: inviteToken, email });
			if (!reservation) {
				throw new APIError("BAD_REQUEST", {
					message: "Invite link is invalid, expired, already used, or does not match this email",
				});
			}

			return {
				context: {
					yelloSignupInviteReservation: reservation,
				},
			};
		},
		after: async (ctx: AuthHookContext) => {
			if (ctx.path === "/sign-up/email") {
				const reservation = getSignupInviteReservation(ctx);
				if (reservation && !reservation.accepted) {
					await releaseSignupInviteReservation(reservation);
				}
			}
			return {};
		},
	},
	user: {
		additionalFields: {
			agentAuthId: {
				type: "string",
				required: false,
				input: false,
			},
			agentDescription: {
				type: "string",
				required: false,
				input: false,
			},
			username: {
				type: "string",
				required: true,
				unique: true,
				input: true,
			},
			isPublic: {
				type: "boolean",
				required: false,
				input: false,
			},
		},
	},
	databaseHooks: {
		user: {
			create: {
				before: async (user) => {
					const username = await validateNewUsername(user.username);

					return {
						data: {
							username,
							isPublic: user.isPublic ?? false,
						},
					};
				},
				after: async (user, context) => {
					if (user.role !== "agent") {
						await ensureBillingCustomer(user.id, user.name);
					}
					const reservation = getSignupInviteReservation(context);
					if (reservation && user.role !== "agent") {
						const accepted = await acceptReservedSignupInvite({
							reservation,
							acceptedByUserId: user.id,
						});
						if (!accepted) {
							throw new APIError("BAD_REQUEST", {
								message: "Invite link could not be accepted",
							});
						}
					}
				},
			},
			update: {
				before: async (user, context) => {
					rememberPublicAgentSearchUserUpdateSyncDecision(context, user);

					// Username changes are only enforceable when we can identify the target user:
					// the self-serve /update-user endpoint, where the session user is the target.
					// Internal updates (email verification, admin flows) never set username.
					const hookContext = context as AuthHookContext | null | undefined;
					const sessionUser = hookContext?.path === "/update-user" ? hookContext.context?.session?.user : null;

					if (user.username === undefined || !sessionUser) {
						return;
					}

					const decision = decideUsernameUpdate(user.username, sessionUser.username);
					switch (decision.kind) {
						case "skip": {
							return;
						}
						case "noop": {
							return { data: { username: decision.username } };
						}
						case "immutable": {
							throw new APIError("BAD_REQUEST", {
								message: "Username cannot be changed once set",
							});
						}
						case "claim": {
							const username = await validateNewUsername(user.username);
							return { data: { username } };
						}
					}
				},
				after: async (user, context) => {
					if (takePublicAgentSearchUserUpdateSyncDecision(context) === "skip") {
						return;
					}

					if (user.role === "agent") {
						assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(user.id));
					} else {
						await syncOwnedAgentSearchDocuments({ type: "user", userId: user.id });
					}
				},
			},
			delete: {
				before: async (user) => {
					if (user.role !== "agent") {
						pendingUserOwnedAgentDeletionCounts.set(
							user,
							await prepareOwnedAgentDeletion({ type: "user", userId: user.id }),
						);
					}
				},
				after: async (user) => {
					if (user.role === "agent") {
						assertAgentSearchMutationSucceeded(await removePublicAgentSearchDocument(user.id));
						return;
					}

					const deletedAgentCount = pendingUserOwnedAgentDeletionCounts.get(user) ?? 0;
					pendingUserOwnedAgentDeletionCounts.delete(user);
					await finalizeOwnedAgentDeletion({ type: "user", userId: user.id }, deletedAgentCount);
				},
			},
		},
	},
	// Plugins
	plugins: [
		admin(),
		apiKey([
			{
				configId: "default",
				defaultPrefix: "yl_",
				// Keys carry their granted capability subset; see createApiKeyAgentSession.
				enableMetadata: true,
			},
			{
				configId: "agent-enrollment",
				defaultPrefix: "yle_",
				references: "organization",
				enableMetadata: true,
			},
		]),
		yelloAgentAuthPlugin,
		deviceAuthorization({
			verificationUri: `${getWebUrl()}/device/authorize`,
			validateClient: (clientId) => clientId === "yello-tui",
			// better-auth 1.6.14 requires the schema key to be present (zod nonoptional bug); {} is a no-op merge.
			schema: {},
		}),
		organization({
			ac: organizationAccessControl,
			roles: organizationRoles,
			allowUserToCreateOrganization: canUserCreateOrganization,
			teams: { enabled: true, defaultTeam: { enabled: false } },
			// Organization invitations. The link must be browser-reachable, so it is
			// built from getWebUrl (WEB_URL / Portless / BETTER_AUTH_URL).
			sendInvitationEmail: async (data) => {
				const inviterName = data.inviter.user.name || data.organization.name;
				await sendCollaboratorInviteEmail(data.email, {
					inviterName,
					inviteUrl: `${getWebUrl()}/invitations/${data.id}`,
				});
			},
			organizationHooks: {
				beforeCreateOrganization: async ({ organization }) => {
					const slug = await validateOrganizationSlug(organization.slug);
					return { data: { ...organization, slug } };
				},
				beforeUpdateOrganization: async ({ organization, member }) => {
					if (organization.slug === undefined) return;
					const slug = await validateOrganizationSlug(organization.slug, member.organizationId);
					return { data: { ...organization, slug } };
				},
				afterUpdateOrganization: async ({ organization }) => {
					if (!organization) return;
					await syncOwnedAgentSearchDocuments({
						type: "organization",
						organizationId: organization.id,
					});
				},
				afterCreateOrganization: async ({ organization }) => {
					await ensureBillingCustomer(organization.id, organization.name);
				},
				beforeDeleteOrganization: async ({ organization }) => {
					pendingOrganizationOwnedAgentDeletionCounts.set(
						organization,
						await prepareOwnedAgentDeletion({ type: "organization", organizationId: organization.id }),
					);
				},
				afterDeleteOrganization: async ({ organization }) => {
					const deletedAgentCount = pendingOrganizationOwnedAgentDeletionCounts.get(organization) ?? 0;
					pendingOrganizationOwnedAgentDeletionCounts.delete(organization);
					await finalizeOwnedAgentDeletion(
						{ type: "organization", organizationId: organization.id },
						deletedAgentCount,
					);
				},
				beforeCreateInvitation: async ({ invitation, organization }) => {
					if (!(await hasOrganizationPlan(organization.id))) {
						throw new APIError("PAYMENT_REQUIRED", { message: ORG_PLAN_REQUIRED_MESSAGE });
					}
					return { data: { role: canonicalizeOrganizationRoles(invitation.role) } };
				},
				beforeAcceptInvitation: async ({ invitation }) => {
					if (invitation.role !== canonicalizeOrganizationRoles(invitation.role)) {
						throw new APIError("BAD_REQUEST", {
							message: "This invitation has a non-canonical organization role; ask an owner to replace it",
						});
					}
				},
				beforeCancelInvitation: async ({ invitation, cancelledBy }) => {
					if (!(await canManageInvitationRole(cancelledBy.id, invitation.organizationId, invitation.role))) {
						throw new APIError("FORBIDDEN", { message: "Only organization owners can cancel owner invitations" });
					}
				},
				beforeCreateTeam: async ({ organization }) => {
					if (!(await hasOrganizationPlan(organization.id))) {
						throw new APIError("PAYMENT_REQUIRED", { message: ORG_PLAN_REQUIRED_MESSAGE });
					}
				},
				beforeAddMember: async ({ member }) => ({
					data: { role: canonicalizeOrganizationRoles(member.role) },
				}),
				afterAddMember: async ({ member, user }) => {
					if (user.role === "agent") {
						assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(member.userId));
					}
				},
				afterRemoveMember: async ({ member, user }) => {
					if (user.role === "agent") {
						assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(member.userId));
					}
				},
				beforeUpdateMemberRole: async ({ newRole }) => ({
					data: { role: canonicalizeOrganizationRoles(newRole) },
				}),
				afterUpdateMemberRole: async ({ member, user }) => {
					if (user.role === "agent") {
						assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(member.userId));
					}
				},
			},
		}),
		// Billing (Autumn over Stripe). Personal billing uses the human user id as
		// customer; explicit organization billing uses the organization id and is
		// gated to org owners/admins. Returning null for agents and non-managers
		// makes the plugin reject checkout/portal requests for scopes they cannot
		// manage.
		// No key is required at boot; requests error only if AUTUMN_SECRET_KEY is
		// missing when billing is used.
		autumn({
			identify: async ({ session, organization }) => {
				const userId = session?.user?.id;
				if (!userId) {
					return null;
				}
				if (organization) {
					if (!(await isOrgBillingManager(organization.id, userId))) {
						return null;
					}
					return { customerId: organization.id, customerData: { name: organization.name } };
				}
				if ((session?.user as { role?: string | null } | undefined)?.role === "agent") {
					return null;
				}
				return { customerId: userId, customerData: { name: session?.user?.name } };
			},
		}),
		bearer(),
		openAPI(),
		dash(),
	],
	// Signup Methods
	emailAndPassword: {
		enabled: true,
		requireEmailVerification: true,
		sendResetPassword: async ({ user, url, token: _token }, _request) => {
			await sendResetPasswordEmail(user.email, url);
		},
		// With requireEmailVerification, Better Auth returns a synthetic success for sign-ups
		// with an existing email (anti-enumeration). Tell the real account owner what happened
		// so they aren't left waiting for a verification email that will never arrive.
		onExistingUserSignUp: async ({ user }, _request) => {
			await sendEmail(
				user.email,
				"You already have a Yello account",
				[
					"Someone (probably you) tried to sign up for Yello with this email address, but it already has an account.",
					"",
					`Sign in instead: ${getWebUrl()}/sign-in`,
					`Forgot your password? Use "Forgot your password?" on the sign-in page to reset it.`,
					"",
					"If this wasn't you, you can ignore this email — no account details were shared.",
				].join("\n"),
			);
		},
	},
	emailVerification: {
		sendOnSignUp: true,
		sendVerificationEmail: async ({ user, url, token: _token }, _request) => {
			const webUrl = getWebUrl();
			const originalUrl = new URL(url);
			const verifyUrl = `${webUrl}/verify-email?token=${originalUrl.searchParams.get("token")}&callbackURL=${encodeURIComponent(originalUrl.searchParams.get("callbackURL") || "/sign-in")}`;
			await sendVerificationEmail(user.email, verifyUrl);
		},
	},
});

/**
 * The type for the authentication context.
 */
export type AuthType = {
	user: typeof auth.$Infer.Session.user | null;
	session: typeof auth.$Infer.Session.session | null;
	agentSession: AgentSession | null;
};

/**
 * The type for the authenticated authentication context.
 */
export type AuthenticatedAuthType = {
	user: typeof auth.$Infer.Session.user;
	session: typeof auth.$Infer.Session.session;
	agentSession: AgentSession | null;
};

function getAgentAuthJwtType(headers: Headers) {
	const bearerToken = headers.get("authorization")?.replace(/^Bearer\s+/i, "");
	if (!bearerToken || bearerToken.split(".").length !== 3) return null;

	try {
		const [encodedHeader] = bearerToken.split(".");
		if (!encodedHeader) return null;
		const header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8")) as { typ?: string };
		return header.typ === "host+jwt" || header.typ === "agent+jwt" ? header.typ : null;
	} catch {
		return null;
	}
}

/**
 * Setup the authentication middleware.
 * @param {Context} c - The Hono context.
 * @param {Next} next - The next middleware function.
 * @returns {Promise<void>} - A promise that resolves when the middleware is complete.
 */

export const setupAuth = createMiddleware<{
	Variables: AuthType;
}>(async (c, next) => {
	const agentAuthJwtType = getAgentAuthJwtType(c.req.raw.headers);
	const session = agentAuthJwtType
		? null
		: await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
	if (!session) {
		let agentSession: AgentSession | null = null;
		if (agentAuthJwtType !== "host+jwt") {
			try {
				agentSession = (await auth.api.getAgentSession({ headers: c.req.raw.headers })) as AgentSession | null;
			} catch {
				agentSession = null;
			}
		}

		if (agentSession) {
			const runtime = await resolveYelloAgentForRuntime(agentSession.agent.id);
			if (!runtime) {
				c.set("user", null);
				c.set("session", null);
				c.set("agentSession", null);
				await next();
				return;
			}

			c.set("user", runtime.user as typeof auth.$Infer.Session.user);
			c.set("session", {
				id: `agent-auth:${agentSession.agent.id}`,
				token: `agent-auth:${agentSession.agent.id}`,
				userId: runtime.yelloAgentUserId,
				expiresAt: new Date(Date.now() + 60 * 60 * 1000),
				createdAt: new Date(),
				updatedAt: new Date(),
				ipAddress: null,
				userAgent: "agent-auth",
			} as typeof auth.$Infer.Session.session);
			c.set("agentSession", agentSession);
			await next();
			return;
		}

		const bearerToken = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
		if (bearerToken && !agentAuthJwtType) {
			try {
				const verification = await auth.api.verifyApiKey({
					body: { key: bearerToken },
				});

				if (verification.valid && verification.key) {
					const apiKeyUserId = verification.key.referenceId;
					if (apiKeyUserId) {
						const [apiKeyUser] = await db
							.select()
							.from(schema.user)
							.where(eq(schema.user.id, apiKeyUserId))
							.limit(1);

						if (apiKeyUser) {
							c.set("user", apiKeyUser as typeof auth.$Infer.Session.user);
							c.set("session", {
								id: `apikey:${verification.key.id}`,
								token: bearerToken,
								userId: apiKeyUserId,
								expiresAt: verification.key.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000),
								createdAt: verification.key.createdAt ?? new Date(),
								updatedAt: new Date(),
								ipAddress: null,
								userAgent: "api-key",
							} as typeof auth.$Infer.Session.session);
							c.set(
								"agentSession",
								apiKeyUser.role === "agent"
									? createApiKeyAgentSession(verification.key.id, verification.key.metadata)
									: null,
							);
							await next();
							return;
						}
					}
				}
			} catch {
				// API key verification failed, fall through to unauthenticated
			}
		}

		c.set("user", null);
		c.set("session", null);
		c.set("agentSession", null);
		await next();
		return;
	}
	c.set("user", session.user);
	c.set("session", session.session);
	c.set("agentSession", null);
	await next();
});

/**
 * Require the user to be authenticated.
 * @param {Context} c - The Hono context.
 * @param {Next} next - The next middleware function.
 * @returns {Promise<void>} - A promise that resolves when the middleware is complete.
 */

export const requireAuth = createMiddleware<{
	Variables: AuthenticatedAuthType;
}>(async (c, next) => {
	const session = c.get("session");
	const user = c.get("user");

	if (!session || !user) {
		return c.json({ error: "Unauthorized" }, 401);
	}
	c.set("user", user);
	c.set("session", session);
	await next();
});
