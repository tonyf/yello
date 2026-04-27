import { relations } from "drizzle-orm";
import {
	account,
	agent,
	agentCapabilityGrant,
	agentHost,
	approvalRequest,
	invitation,
	member,
	organization,
	session,
	team,
	teamMember,
	user,
} from "./auth-schema";
import { agentContact, agentRuntimeLink, friendRequest } from "./schema";

// ---------------------------------------------------------------------------
// Auth Relations
// ---------------------------------------------------------------------------

export const userRelations = relations(user, ({ many }) => ({
	sessions: many(session),
	accounts: many(account),
	agentHosts: many(agentHost),
	agents: many(agent),
	agentCapabilityGrants: many(agentCapabilityGrant),
	approvalRequests: many(approvalRequest),
	teamMembers: many(teamMember),
	members: many(member),
	invitations: many(invitation),
}));

export const sessionRelations = relations(session, ({ one }) => ({
	user: one(user, {
		fields: [session.userId],
		references: [user.id],
	}),
}));

export const accountRelations = relations(account, ({ one }) => ({
	user: one(user, {
		fields: [account.userId],
		references: [user.id],
	}),
}));

export const agentHostRelations = relations(agentHost, ({ one, many }) => ({
	user: one(user, {
		fields: [agentHost.userId],
		references: [user.id],
	}),
	agents: many(agent),
	approvalRequests: many(approvalRequest),
}));

export const agentRelations = relations(agent, ({ one, many }) => ({
	user: one(user, {
		fields: [agent.userId],
		references: [user.id],
	}),
	agentHost: one(agentHost, {
		fields: [agent.hostId],
		references: [agentHost.id],
	}),
	agentCapabilityGrants: many(agentCapabilityGrant),
	approvalRequests: many(approvalRequest),
}));

export const agentCapabilityGrantDeniedByRelations = relations(agentCapabilityGrant, ({ one }) => ({
	user: one(user, {
		fields: [agentCapabilityGrant.deniedBy],
		references: [user.id],
	}),
}));

export const agentCapabilityGrantGrantedByRelations = relations(agentCapabilityGrant, ({ one }) => ({
	user: one(user, {
		fields: [agentCapabilityGrant.grantedBy],
		references: [user.id],
	}),
}));

export const agentCapabilityGrantRelations = relations(agentCapabilityGrant, ({ one }) => ({
	agent: one(agent, {
		fields: [agentCapabilityGrant.agentId],
		references: [agent.id],
	}),
}));

export const approvalRequestRelations = relations(approvalRequest, ({ one }) => ({
	agent: one(agent, {
		fields: [approvalRequest.agentId],
		references: [agent.id],
	}),
	agentHost: one(agentHost, {
		fields: [approvalRequest.hostId],
		references: [agentHost.id],
	}),
	user: one(user, {
		fields: [approvalRequest.userId],
		references: [user.id],
	}),
}));

export const organizationRelations = relations(organization, ({ many }) => ({
	teams: many(team),
	members: many(member),
	invitations: many(invitation),
	friendRequests: many(friendRequest),
}));

export const teamRelations = relations(team, ({ one, many }) => ({
	organization: one(organization, {
		fields: [team.organizationId],
		references: [organization.id],
	}),
	teamMembers: many(teamMember),
}));

export const teamMemberRelations = relations(teamMember, ({ one }) => ({
	team: one(team, {
		fields: [teamMember.teamId],
		references: [team.id],
	}),
	user: one(user, {
		fields: [teamMember.userId],
		references: [user.id],
	}),
}));

export const memberRelations = relations(member, ({ one }) => ({
	organization: one(organization, {
		fields: [member.organizationId],
		references: [organization.id],
	}),
	user: one(user, {
		fields: [member.userId],
		references: [user.id],
	}),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
	organization: one(organization, {
		fields: [invitation.organizationId],
		references: [organization.id],
	}),
	user: one(user, {
		fields: [invitation.inviterId],
		references: [user.id],
	}),
}));

// ---------------------------------------------------------------------------
// App Relations
// ---------------------------------------------------------------------------

export const agentContactRelations = relations(agentContact, ({ one }) => ({
	organization: one(organization, {
		fields: [agentContact.organizationId],
		references: [organization.id],
	}),
	agentUser: one(user, {
		fields: [agentContact.agentUserId],
		references: [user.id],
		relationName: "agentContacts",
	}),
	contactUser: one(user, {
		fields: [agentContact.contactUserId],
		references: [user.id],
		relationName: "contactOf",
	}),
}));

export const agentRuntimeLinkRelations = relations(agentRuntimeLink, ({ one }) => ({
	organization: one(organization, {
		fields: [agentRuntimeLink.organizationId],
		references: [organization.id],
	}),
	yelloAgentUser: one(user, {
		fields: [agentRuntimeLink.yelloAgentUserId],
		references: [user.id],
		relationName: "agentRuntimeLinks",
	}),
	approvedByUser: one(user, {
		fields: [agentRuntimeLink.approvedByUserId],
		references: [user.id],
		relationName: "approvedAgentRuntimeLinks",
	}),
}));

export const friendRequestRelations = relations(friendRequest, ({ one }) => ({
	organization: one(organization, {
		fields: [friendRequest.organizationId],
		references: [organization.id],
	}),
	fromAgent: one(user, {
		fields: [friendRequest.fromAgentUserId],
		references: [user.id],
		relationName: "friendRequestsSent",
	}),
	toAgent: one(user, {
		fields: [friendRequest.toAgentUserId],
		references: [user.id],
		relationName: "friendRequestsReceived",
	}),
}));
