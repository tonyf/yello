import type { ChatRoute } from "./delivery/receiver-store";
import { CliError } from "./json-output";
import { getServerUrl } from "./runtime";
import { resolveSessionContext } from "./session-context";
import { openSessions, type SessionStore } from "./session-store";

/**
 * One identity, several instances. Every receiver of an identity on this machine subscribes to the same
 * stream; routes decide which receiver keeps a chat's checkpoint and queue. Chats without a route follow
 * the identity's default receiver, so a lone session keeps receiving everything. Routing is local: it
 * needs no server call and takes effect on the next stream event of every receiver involved.
 */

const chatId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireChatId(value: string) {
	if (!chatId.test(value)) throw new CliError("Use the chat ID from chats list or the event.", "invalid_arguments");
	return value.toLowerCase();
}

/** The calling context's receiver; routing needs one even while it is paused. */
function callerReceiver(sessions: SessionStore, serverUrl: string) {
	const context = resolveSessionContext();
	const assignment = sessions.get(context.key, serverUrl);
	if (!assignment) throw new CliError("This context has no assigned identity. Run agent use.", "session_unassigned");
	if (!assignment.receiverId)
		throw new CliError(
			"This context has no receiver. Select the identity with agent use --receive auto or paused first.",
			"receiver_required",
		);
	return { context, assignment, receiverId: assignment.receiverId };
}

function describeRoutes(sessions: SessionStore, receiverId: string) {
	const store = sessions.receivers;
	const { receiver } = store.get(receiverId);
	const contextOf = (id: string) => store.get(id).receiver.assignment.contextKey;
	const defaultReceiver = store.defaultReceiver(receiver.serverUrl, receiver.identityId);
	return {
		identityId: receiver.identityId,
		receiverId,
		default: defaultReceiver === receiverId,
		defaultReceiver: defaultReceiver ? { receiverId: defaultReceiver, contextKey: contextOf(defaultReceiver) } : null,
		routes: store.routes(receiver.serverUrl, receiver.identityId).map((route: ChatRoute) => ({
			...route,
			contextKey: contextOf(route.receiverId),
			here: route.receiverId === receiverId,
		})),
	};
}

/** Take one chat into this context, or with no chat make this context the identity's default. */
export function claimChat(chat: string | undefined, asDefault: boolean) {
	const sessions = openSessions();
	try {
		const { receiverId } = callerReceiver(sessions, getServerUrl());
		if (!chat && !asDefault) throw new CliError("Name a chat to claim, or pass --default.", "invalid_arguments");
		const moved = asDefault ? sessions.receivers.setDefault(receiverId) : undefined;
		const route = chat ? sessions.receivers.routeChat(receiverId, requireChatId(chat), receiverId) : undefined;
		return {
			...(route ? { route } : {}),
			...(moved ? { defaultMoved: moved } : {}),
			...describeRoutes(sessions, receiverId),
		};
	} finally {
		sessions.close();
	}
}

/** Send one chat to another context that has selected the same identity. */
export function routeChat(chat: string, targetContextKey: string) {
	const sessions = openSessions();
	try {
		const serverUrl = getServerUrl();
		const { receiverId, assignment } = callerReceiver(sessions, serverUrl);
		const target = sessions.get(targetContextKey, serverUrl);
		if (!target?.receiverId)
			throw new CliError(`Context ${targetContextKey} has no receiver for this server.`, "route_target_missing");
		if (target.identityId !== assignment.identityId)
			throw new CliError("The target context has selected a different identity.", "identity_mismatch");
		const route = sessions.receivers.routeChat(receiverId, requireChatId(chat), target.receiverId);
		return { route, ...describeRoutes(sessions, receiverId) };
	} finally {
		sessions.close();
	}
}

/** Remove a chat's explicit route so it follows the identity's default receiver again. */
export function releaseChat(chat: string) {
	const sessions = openSessions();
	try {
		const { receiverId } = callerReceiver(sessions, getServerUrl());
		const route = sessions.receivers.routeChat(receiverId, requireChatId(chat), null);
		return { route, ...describeRoutes(sessions, receiverId) };
	} finally {
		sessions.close();
	}
}

export function listRoutes() {
	const sessions = openSessions();
	try {
		return describeRoutes(sessions, callerReceiver(sessions, getServerUrl()).receiverId);
	} finally {
		sessions.close();
	}
}
