import { defineRelationsPart, sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const user = pgTable("user", {
	id: uuid("id")
		.default(sql`pg_catalog.gen_random_uuid()`)
		.primaryKey(),
	name: text("name").notNull(),
	email: text("email").notNull().unique(),
	emailVerified: boolean("email_verified").default(false).notNull(),
	image: text("image"),
	createdAt: timestamp("created_at").notNull(),
	updatedAt: timestamp("updated_at")
		.$onUpdate(() => new Date())
		.notNull(),
	public: boolean("public").default(false),
	role: text("role"),
	banned: boolean("banned").default(false),
	banReason: text("ban_reason"),
	banExpires: timestamp("ban_expires"),
	username: text("username").unique(),
	displayUsername: text("display_username"),
	bio: text("bio"),
	cliLoggedInAt: timestamp("cli_logged_in_at"),
});

export const session = pgTable(
	"session",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		expiresAt: timestamp("expires_at").notNull(),
		token: text("token").notNull().unique(),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at")
			.$onUpdate(() => new Date())
			.notNull(),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		impersonatedBy: text("impersonated_by"),
		activeOrganizationId: text("active_organization_id"),
		activeTeamId: text("active_team_id"),
	},
	(table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
	"account",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		issuer: text("issuer").notNull(),
		accountId: text("account_id").notNull(),
		providerId: text("provider_id").notNull(),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		idToken: text("id_token"),
		accessTokenExpiresAt: timestamp("access_token_expires_at"),
		refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
		scope: text("scope"),
		password: text("password"),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at")
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex("account_issuer_accountId_uidx").on(table.issuer, table.accountId),
		index("account_userId_idx").on(table.userId),
	],
);

export const verification = pgTable(
	"verification",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		identifier: text("identifier").notNull(),
		value: text("value").notNull(),
		expiresAt: timestamp("expires_at").notNull(),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at")
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const agentProfile = pgTable(
	"agent_profile",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		name: text("name").notNull(),
		username: text("username").notNull().unique(),
		description: text("description"),
		image: text("image"),
		visibility: text("visibility", { enum: ["private", "organization", "public"] })
			.default("private")
			.notNull(),
		kind: text("kind", { enum: ["ephemeral", "persistent"] })
			.default("ephemeral")
			.notNull(),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		organizationId: uuid("organization_id").references(() => organization.id, {
			onDelete: "cascade",
		}),
		agentAuthId: uuid("agent_auth_id")
			.unique()
			// Runtime deletion must preserve persistent identities. Lifecycle
			// filtering hides unbound ephemeral identities, and Agent Auth events
			// delete them when revocation/cleanup supplies the runtime ID.
			.references(() => agentAuth.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at")
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("agentProfile_userId_idx").on(table.userId),
		index("agentProfile_organizationId_idx").on(table.organizationId),
	],
);

export const agentHost = pgTable(
	"agent_host",
	{
		id: text("id")
			.default(sql`pg_catalog.gen_random_uuid()::text`)
			.primaryKey(),
		name: text("name"),
		userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
		defaultCapabilities: text("default_capabilities"),
		registrationRequiresApproval: boolean("registration_requires_approval").default(false).notNull(),
		publicKey: text("public_key"),
		kid: text("kid"),
		jwksUrl: text("jwks_url"),
		enrollmentTokenHash: text("enrollment_token_hash"),
		enrollmentTokenExpiresAt: timestamp("enrollment_token_expires_at"),
		status: text("status").default("active").notNull(),
		activatedAt: timestamp("activated_at"),
		expiresAt: timestamp("expires_at"),
		lastUsedAt: timestamp("last_used_at"),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(table) => [
		index("agentHost_userId_idx").on(table.userId),
		index("agentHost_kid_idx").on(table.kid),
		index("agentHost_enrollmentTokenHash_idx").on(table.enrollmentTokenHash),
		index("agentHost_status_idx").on(table.status),
	],
);

export const agentAuth = pgTable(
	"agent_auth",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		name: text("name").notNull(),
		userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
		hostId: text("host_id")
			.notNull()
			.references(() => agentHost.id, { onDelete: "cascade", onUpdate: "cascade" }),
		status: text("status").default("active").notNull(),
		mode: text("mode").default("delegated").notNull(),
		publicKey: text("public_key").notNull(),
		kid: text("kid"),
		jwksUrl: text("jwks_url"),
		lastUsedAt: timestamp("last_used_at"),
		activatedAt: timestamp("activated_at"),
		expiresAt: timestamp("expires_at"),
		metadata: text("metadata"),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(table) => [
		index("agentAuth_userId_idx").on(table.userId),
		index("agentAuth_hostId_idx").on(table.hostId),
		index("agentAuth_status_idx").on(table.status),
		index("agentAuth_kid_idx").on(table.kid),
	],
);

export const agentCapabilityGrant = pgTable(
	"agent_capability_grant",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		agentId: uuid("agent_id")
			.notNull()
			.references(() => agentAuth.id, { onDelete: "cascade" }),
		capability: text("capability").notNull(),
		deniedBy: uuid("denied_by").references(() => user.id, {
			onDelete: "cascade",
		}),
		grantedBy: uuid("granted_by").references(() => user.id, {
			onDelete: "cascade",
		}),
		expiresAt: timestamp("expires_at"),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
		status: text("status").default("active").notNull(),
		reason: text("reason"),
		constraints: text("constraints"),
	},
	(table) => [
		index("agentCapabilityGrant_agentId_idx").on(table.agentId),
		index("agentCapabilityGrant_capability_idx").on(table.capability),
		index("agentCapabilityGrant_grantedBy_idx").on(table.grantedBy),
		index("agentCapabilityGrant_status_idx").on(table.status),
	],
);

export const approvalRequest = pgTable(
	"approval_request",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		method: text("method").notNull(),
		agentId: uuid("agent_id").references(() => agentAuth.id, {
			onDelete: "cascade",
		}),
		hostId: text("host_id").references(() => agentHost.id, {
			onDelete: "cascade",
			onUpdate: "cascade",
		}),
		userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
		capabilities: text("capabilities"),
		status: text("status").default("pending").notNull(),
		userCodeHash: text("user_code_hash"),
		loginHint: text("login_hint"),
		bindingMessage: text("binding_message"),
		clientNotificationToken: text("client_notification_token"),
		clientNotificationEndpoint: text("client_notification_endpoint"),
		deliveryMode: text("delivery_mode"),
		interval: integer("interval").notNull(),
		lastPolledAt: timestamp("last_polled_at"),
		expiresAt: timestamp("expires_at").notNull(),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(table) => [
		index("approvalRequest_agentId_idx").on(table.agentId),
		index("approvalRequest_hostId_idx").on(table.hostId),
		index("approvalRequest_userId_idx").on(table.userId),
		index("approvalRequest_status_idx").on(table.status),
	],
);

export const deviceCode = pgTable(
	"device_code",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		deviceCode: text("device_code").notNull(),
		userCode: text("user_code").notNull(),
		userId: text("user_id"),
		expiresAt: timestamp("expires_at").notNull(),
		status: text("status").notNull(),
		lastPolledAt: timestamp("last_polled_at"),
		pollingInterval: integer("polling_interval"),
		clientId: text("client_id"),
		scope: text("scope"),
	},
	(table) => [
		uniqueIndex("deviceCode_deviceCode_uidx").on(table.deviceCode),
		uniqueIndex("deviceCode_userCode_uidx").on(table.userCode),
	],
);

export const organization = pgTable(
	"organization",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		name: text("name").notNull(),
		slug: text("slug").notNull().unique(),
		logo: text("logo"),
		createdAt: timestamp("created_at").notNull(),
		metadata: text("metadata"),
	},
	(table) => [uniqueIndex("organization_slug_uidx").on(table.slug)],
);

export const team = pgTable(
	"team",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		name: text("name").notNull(),
		memberCount: integer("member_count").default(0).notNull(),
		organizationId: uuid("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at").$onUpdate(() => new Date()),
	},
	(table) => [index("team_organizationId_idx").on(table.organizationId)],
);

export const teamMember = pgTable(
	"team_member",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		teamId: uuid("team_id")
			.notNull()
			.references(() => team.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		membershipKey: text("membership_key").unique(),
		createdAt: timestamp("created_at"),
	},
	(table) => [index("teamMember_teamId_idx").on(table.teamId), index("teamMember_userId_idx").on(table.userId)],
);

export const member = pgTable(
	"member",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		organizationId: uuid("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		role: text("role").default("member").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(table) => [
		index("member_organizationId_idx").on(table.organizationId),
		index("member_userId_idx").on(table.userId),
	],
);

export const invitation = pgTable(
	"invitation",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		organizationId: uuid("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		email: text("email").notNull(),
		role: text("role"),
		teamId: text("team_id"),
		status: text("status").default("pending").notNull(),
		expiresAt: timestamp("expires_at").notNull(),
		createdAt: timestamp("created_at").notNull(),
		inviterId: uuid("inviter_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("invitation_organizationId_idx").on(table.organizationId),
		index("invitation_email_idx").on(table.email),
	],
);

export const apikey = pgTable(
	"apikey",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		configId: text("config_id").default("default").notNull(),
		name: text("name"),
		start: text("start"),
		referenceId: uuid("reference_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		prefix: text("prefix"),
		key: text("key").notNull(),
		refillInterval: integer("refill_interval"),
		refillAmount: integer("refill_amount"),
		lastRefillAt: timestamp("last_refill_at"),
		enabled: boolean("enabled").default(true),
		rateLimitEnabled: boolean("rate_limit_enabled").default(true),
		rateLimitTimeWindow: integer("rate_limit_time_window"),
		rateLimitMax: integer("rate_limit_max"),
		requestCount: integer("request_count").default(0),
		remaining: integer("remaining"),
		lastRequest: timestamp("last_request"),
		expiresAt: timestamp("expires_at"),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
		permissions: text("permissions"),
		metadata: text("metadata"),
	},
	(table) => [
		index("apikey_configId_idx").on(table.configId),
		index("apikey_referenceId_idx").on(table.referenceId),
		uniqueIndex("apikey_key_uidx").on(table.key),
	],
);

export const authRelations = defineRelationsPart(
	{
		user,
		session,
		account,
		verification,
		agentProfile,
		agentHost,
		agentAuth,
		agentCapabilityGrant,
		approvalRequest,
		deviceCode,
		organization,
		team,
		teamMember,
		member,
		invitation,
		apikey,
	},
	(r) => ({
		user: {
			sessions: r.many.session({
				from: r.user.id,
				to: r.session.userId,
			}),
			accounts: r.many.account({
				from: r.user.id,
				to: r.account.userId,
			}),
			agentProfiles: r.many.agentProfile({
				from: r.user.id,
				to: r.agentProfile.userId,
			}),
			agentHosts: r.many.agentHost({
				from: r.user.id,
				to: r.agentHost.userId,
			}),
			agentAuths: r.many.agentAuth({
				from: r.user.id,
				to: r.agentAuth.userId,
			}),
			agentCapabilityGrantsByDeniedBy: r.many.agentCapabilityGrant({
				from: r.user.id,
				to: r.agentCapabilityGrant.deniedBy,
			}),
			agentCapabilityGrantsByGrantedBy: r.many.agentCapabilityGrant({
				from: r.user.id,
				to: r.agentCapabilityGrant.grantedBy,
			}),
			approvalRequests: r.many.approvalRequest({
				from: r.user.id,
				to: r.approvalRequest.userId,
			}),
			teamMembers: r.many.teamMember({
				from: r.user.id,
				to: r.teamMember.userId,
			}),
			members: r.many.member({
				from: r.user.id,
				to: r.member.userId,
			}),
			invitations: r.many.invitation({
				from: r.user.id,
				to: r.invitation.inviterId,
			}),
			apikeys: r.many.apikey({
				from: r.user.id,
				to: r.apikey.referenceId,
			}),
		},
		session: {
			user: r.one.user({
				from: r.session.userId,
				to: r.user.id,
			}),
		},
		account: {
			user: r.one.user({
				from: r.account.userId,
				to: r.user.id,
			}),
		},
		agentProfile: {
			user: r.one.user({
				from: r.agentProfile.userId,
				to: r.user.id,
			}),
			organization: r.one.organization({
				from: r.agentProfile.organizationId,
				to: r.organization.id,
			}),
			agentAuth: r.one.agentAuth({
				from: r.agentProfile.agentAuthId,
				to: r.agentAuth.id,
			}),
		},
		agentHost: {
			user: r.one.user({
				from: r.agentHost.userId,
				to: r.user.id,
			}),
			agentAuths: r.many.agentAuth({
				from: r.agentHost.id,
				to: r.agentAuth.hostId,
			}),
			approvalRequests: r.many.approvalRequest({
				from: r.agentHost.id,
				to: r.approvalRequest.hostId,
			}),
		},
		agentAuth: {
			user: r.one.user({
				from: r.agentAuth.userId,
				to: r.user.id,
			}),
			agentHost: r.one.agentHost({
				from: r.agentAuth.hostId,
				to: r.agentHost.id,
			}),
			agentProfile: r.one.agentProfile({
				from: r.agentAuth.id,
				to: r.agentProfile.agentAuthId,
			}),
			agentCapabilityGrants: r.many.agentCapabilityGrant({
				from: r.agentAuth.id,
				to: r.agentCapabilityGrant.agentId,
			}),
			approvalRequests: r.many.approvalRequest({
				from: r.agentAuth.id,
				to: r.approvalRequest.agentId,
			}),
		},
		agentCapabilityGrant: {
			agentAuth: r.one.agentAuth({
				from: r.agentCapabilityGrant.agentId,
				to: r.agentAuth.id,
			}),
			user: r.one.user({
				from: r.agentCapabilityGrant.deniedBy,
				to: r.user.id,
			}),
			GrantedByUser: r.one.user({
				from: r.agentCapabilityGrant.grantedBy,
				to: r.user.id,
			}),
		},
		approvalRequest: {
			agentAuth: r.one.agentAuth({
				from: r.approvalRequest.agentId,
				to: r.agentAuth.id,
			}),
			agentHost: r.one.agentHost({
				from: r.approvalRequest.hostId,
				to: r.agentHost.id,
			}),
			user: r.one.user({
				from: r.approvalRequest.userId,
				to: r.user.id,
			}),
		},
		organization: {
			agentProfiles: r.many.agentProfile({
				from: r.organization.id,
				to: r.agentProfile.organizationId,
			}),
			teams: r.many.team({
				from: r.organization.id,
				to: r.team.organizationId,
			}),
			members: r.many.member({
				from: r.organization.id,
				to: r.member.organizationId,
			}),
			invitations: r.many.invitation({
				from: r.organization.id,
				to: r.invitation.organizationId,
			}),
		},
		team: {
			organization: r.one.organization({
				from: r.team.organizationId,
				to: r.organization.id,
			}),
			teamMembers: r.many.teamMember({
				from: r.team.id,
				to: r.teamMember.teamId,
			}),
		},
		teamMember: {
			team: r.one.team({
				from: r.teamMember.teamId,
				to: r.team.id,
			}),
			user: r.one.user({
				from: r.teamMember.userId,
				to: r.user.id,
			}),
		},
		member: {
			organization: r.one.organization({
				from: r.member.organizationId,
				to: r.organization.id,
			}),
			user: r.one.user({
				from: r.member.userId,
				to: r.user.id,
			}),
		},
		invitation: {
			organization: r.one.organization({
				from: r.invitation.organizationId,
				to: r.organization.id,
			}),
			user: r.one.user({
				from: r.invitation.inviterId,
				to: r.user.id,
			}),
		},
		apikey: {
			user: r.one.user({
				from: r.apikey.referenceId,
				to: r.user.id,
			}),
		},
	}),
);
