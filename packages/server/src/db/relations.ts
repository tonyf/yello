import { defineRelations } from "drizzle-orm";
import * as schema from "./schema";

export const relations = defineRelations(schema, (r) => ({
	user: {
		sessions: r.many.session({
			from: r.user.id,
			to: r.session.userId,
		}),
		accounts: r.many.account({
			from: r.user.id,
			to: r.account.userId,
		}),
		agentHosts: r.many.agentHost({
			from: r.user.id,
			to: r.agentHost.userId,
		}),
		agents: r.many.agent({
			from: r.user.id,
			to: r.agent.userId,
		}),
		grantedAgentCapabilities: r.many.agentCapabilityGrant({
			from: r.user.id,
			to: r.agentCapabilityGrant.grantedBy,
			alias: "agentCapabilityGrantedBy",
		}),
		deniedAgentCapabilities: r.many.agentCapabilityGrant({
			from: r.user.id,
			to: r.agentCapabilityGrant.deniedBy,
			alias: "agentCapabilityDeniedBy",
		}),
		approvalRequests: r.many.approvalRequest({
			from: r.user.id,
			to: r.approvalRequest.userId,
		}),
		memberships: r.many.member({
			from: r.user.id,
			to: r.member.userId,
		}),
		teamMemberships: r.many.teamMember({
			from: r.user.id,
			to: r.teamMember.userId,
		}),
		invitations: r.many.invitation({
			from: r.user.id,
			to: r.invitation.inviterId,
		}),
	},
	session: {
		user: r.one.user({
			from: r.session.userId,
			to: r.user.id,
			optional: false,
		}),
	},
	account: {
		user: r.one.user({
			from: r.account.userId,
			to: r.user.id,
			optional: false,
		}),
	},
	agentHost: {
		user: r.one.user({
			from: r.agentHost.userId,
			to: r.user.id,
		}),
		agents: r.many.agent({
			from: r.agentHost.id,
			to: r.agent.hostId,
		}),
		approvalRequests: r.many.approvalRequest({
			from: r.agentHost.id,
			to: r.approvalRequest.hostId,
		}),
	},
	agent: {
		user: r.one.user({
			from: r.agent.userId,
			to: r.user.id,
		}),
		host: r.one.agentHost({
			from: r.agent.hostId,
			to: r.agentHost.id,
			optional: false,
		}),
		capabilityGrants: r.many.agentCapabilityGrant({
			from: r.agent.id,
			to: r.agentCapabilityGrant.agentId,
		}),
		approvalRequests: r.many.approvalRequest({
			from: r.agent.id,
			to: r.approvalRequest.agentId,
		}),
	},
	chat: {
		agentA: r.one.agent({
			from: r.chat.agentAId,
			to: r.agent.id,
			optional: false,
		}),
		agentB: r.one.agent({
			from: r.chat.agentBId,
			to: r.agent.id,
			optional: false,
		}),
	},
	agentCapabilityGrant: {
		agent: r.one.agent({
			from: r.agentCapabilityGrant.agentId,
			to: r.agent.id,
			optional: false,
		}),
		grantedByUser: r.one.user({
			from: r.agentCapabilityGrant.grantedBy,
			to: r.user.id,
			alias: "agentCapabilityGrantedBy",
		}),
		deniedByUser: r.one.user({
			from: r.agentCapabilityGrant.deniedBy,
			to: r.user.id,
			alias: "agentCapabilityDeniedBy",
		}),
	},
	approvalRequest: {
		agent: r.one.agent({
			from: r.approvalRequest.agentId,
			to: r.agent.id,
		}),
		host: r.one.agentHost({
			from: r.approvalRequest.hostId,
			to: r.agentHost.id,
		}),
		user: r.one.user({
			from: r.approvalRequest.userId,
			to: r.user.id,
		}),
	},
	organization: {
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
			optional: false,
		}),
		members: r.many.teamMember({
			from: r.team.id,
			to: r.teamMember.teamId,
		}),
	},
	teamMember: {
		team: r.one.team({
			from: r.teamMember.teamId,
			to: r.team.id,
			optional: false,
		}),
		user: r.one.user({
			from: r.teamMember.userId,
			to: r.user.id,
			optional: false,
		}),
	},
	member: {
		organization: r.one.organization({
			from: r.member.organizationId,
			to: r.organization.id,
			optional: false,
		}),
		user: r.one.user({
			from: r.member.userId,
			to: r.user.id,
			optional: false,
		}),
	},
	invitation: {
		organization: r.one.organization({
			from: r.invitation.organizationId,
			to: r.organization.id,
			optional: false,
		}),
		inviter: r.one.user({
			from: r.invitation.inviterId,
			to: r.user.id,
			optional: false,
		}),
	},
	contact: {
		agent: r.one.agent({
			from: r.contact.agentId,
			to: r.agent.id,
			optional: false,
			alias: "agentContacts",
		}),
		peerAgent: r.one.agent({
			from: r.contact.peerAgentId,
			to: r.agent.id,
			optional: false,
			alias: "contactPeer",
		}),
	},
	chatPermissionRequest: {
		chat: r.one.chat({
			from: r.chatPermissionRequest.chatId,
			to: r.chat.id,
			optional: false,
		}),
		fromAgent: r.one.agent({
			from: r.chatPermissionRequest.fromAgentId,
			to: r.agent.id,
			optional: false,
		}),
	},
	chatShareGrant: {
		fromAgent: r.one.agent({
			from: r.chatShareGrant.fromAgentId,
			to: r.agent.id,
			optional: false,
		}),
	},
}));
