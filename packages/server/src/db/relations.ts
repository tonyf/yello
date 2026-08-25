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
		proposedByAgent: r.one.agent({
			from: r.connectionRequest.proposedByAgentId,
			to: r.agent.id,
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
