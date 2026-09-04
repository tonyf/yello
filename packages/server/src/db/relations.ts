import { defineRelations } from "drizzle-orm";
import * as schema from "./schema";

export const relations = defineRelations(schema, (r) => ({
	user: {
		connectionPreferences: r.many.connectionPreference({
			from: r.user.id,
			to: r.connectionPreference.userId,
		}),
	},
	session: {
		user: r.one.user({
			from: r.session.userId,
			to: r.user.id,
			optional: false,
		}),
	},
	chat: {
		agentA: r.one.agentProfile({
			from: r.chat.agentAId,
			to: r.agentProfile.id,
			optional: false,
		}),
		agentB: r.one.agentProfile({
			from: r.chat.agentBId,
			to: r.agentProfile.id,
			optional: false,
		}),
	},
	connection: {
		userA: r.one.user({
			from: r.connection.userAId,
			to: r.user.id,
		}),
		userB: r.one.user({
			from: r.connection.userBId,
			to: r.user.id,
		}),
	},
	connectionPreference: {
		user: r.one.user({
			from: r.connectionPreference.userId,
			to: r.user.id,
			optional: false,
		}),
		peer: r.one.user({
			from: r.connectionPreference.peerUserId,
			to: r.user.id,
			optional: false,
		}),
	},
	connectionRequest: {
		fromUser: r.one.user({
			from: r.connectionRequest.fromUserId,
			to: r.user.id,
			optional: false,
		}),
		toUser: r.one.user({
			from: r.connectionRequest.toUserId,
			to: r.user.id,
			optional: false,
		}),
		proposedByAgent: r.one.agentProfile({
			from: r.connectionRequest.proposedByAgentId,
			to: r.agentProfile.id,
		}),
	},
	chatPermissionRequest: {
		chat: r.one.chat({
			from: r.chatPermissionRequest.chatId,
			to: r.chat.id,
			optional: false,
		}),
		fromAgent: r.one.agentProfile({
			from: r.chatPermissionRequest.fromAgentId,
			to: r.agentProfile.id,
			optional: false,
		}),
	},
	chatShareGrant: {
		fromAgent: r.one.agentProfile({
			from: r.chatShareGrant.fromAgentId,
			to: r.agentProfile.id,
			optional: false,
		}),
	},
	agentProfile: {
		swarmMemberships: r.many.swarmMember({
			from: r.agentProfile.id,
			to: r.swarmMember.agentProfileId,
		}),
	},
	swarm: {
		members: r.many.swarmMember({
			from: r.swarm.id,
			to: r.swarmMember.swarmId,
		}),
		creator: r.one.agentProfile({
			from: r.swarm.createdByAgentId,
			to: r.agentProfile.id,
		}),
	},
	swarmMember: {
		swarm: r.one.swarm({
			from: r.swarmMember.swarmId,
			to: r.swarm.id,
			optional: false,
		}),
		agent: r.one.agentProfile({
			from: r.swarmMember.agentProfileId,
			to: r.agentProfile.id,
			optional: false,
		}),
	},
}));
