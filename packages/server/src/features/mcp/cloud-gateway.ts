import { db, type DbTransaction } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import { agentProfile, mcpCloudAction, user } from "@server/db/schema";
import { withChatAppendAdmission } from "@server/features/chat/write-admission";
import { AppendOperation } from "@server/protocol/directional";
import { HOSTED_MCP_EXCHANGE_SCHEME, HOSTED_MCP_GATEWAY_KEY_HEADER } from "@server/protocol/hosted-mcp";
import { readApiBody } from "@server/protocol/http-body";
import type { ToolArguments } from "@server/protocol/mcp-tools";
import { eq } from "drizzle-orm";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { authorizedCloudAction, cloudActionResult, requireProcessingClaim } from "./cloud-actions";
import {
	CloudContextError,
	requireCloudScopes,
	resolveCloudAgent,
	resolveCloudConnectionPrincipal,
	type CloudAgentPrincipal,
	type CloudConnectionPrincipal,
} from "./cloud-connection";
import { cloudDigest, cloudProcessingContext } from "./cloud-policy";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import { createHostedExchangeToken, type LocalGatewayConfig } from "./hosted-local-auth";
import type { HostedAgentPrincipal, HostedGrantClaims } from "./hosted-principal";

export type CloudGatewayConfig = LocalGatewayConfig & { gatewayUrl: string; localGatewayKey: string };

export async function resolveCloudGatewayPrincipal(
	claims: HostedGrantClaims,
	resource: string,
): Promise<HostedAgentPrincipal | null> {
	const connection = await resolveCloudConnectionPrincipal(claims, resource);

	if (!connection) return resolveHostedAgentPrincipal(claims, resource);

	if (!claims.mcp_binding || !claims.mcp_tool) return null;

	try {
		const agent = await resolveCloudAgent(connection, claims.mcp_binding);

		if (claims.mcp_action) {
			const { action } = await authorizedCloudAction(connection, claims.mcp_action);

			if (
				action.bindingId !== agent.bindingId ||
				action.attemptId !== claims.mcp_attempt ||
				action.admissionFence !== (claims.mcp_fence ?? null)
			)
				return null;
		}

		return agent;
	} catch (error) {
		if (error instanceof CloudContextError) return null;
		throw error;
	}
}

/** Credentials are source-issued, operation-bound, short-lived and sent only to the configured private origin. */
export async function callCloudGateway(
	config: CloudGatewayConfig,
	connection: CloudConnectionPrincipal,
	agent: CloudAgentPrincipal,
	name: string,
	args: ToolArguments,
	oauthExpiresAt: number,
	signal: AbortSignal,
	action?: typeof mcpCloudAction.$inferSelect,
) {
	const content = z
		.string()
		.optional()
		.parse(args.content ?? args.body);

	const exchange: JWTPayload = {
		...connection.claims,
		exp: oauthExpiresAt,
		mcp_binding: agent.bindingId,
		mcp_tool: name,
	};

	if (content !== undefined) exchange.mcp_content = cloudDigest(content.trim());

	if (action) {
		exchange.mcp_action = action.id;
		exchange.mcp_attempt = action.attemptId;
		exchange.mcp_fence = action.admissionFence ?? undefined;
	}

	const token = await createHostedExchangeToken(config, exchange, agent.consentedScopes);

	const response = await fetch(new URL("/cloud", config.gatewayUrl), {
		method: "POST",
		redirect: "error",
		signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
		headers: {
			authorization: `${HOSTED_MCP_EXCHANGE_SCHEME} ${token}`,
			[HOSTED_MCP_GATEWAY_KEY_HEADER]: config.localGatewayKey,
			"content-type": "application/json",
		},
		body: JSON.stringify({ name, arguments: args }),
	});

	const data = z
		.object({ ok: z.boolean(), data: z.json().optional(), error: z.json().optional() })
		.safeParse(JSON.parse(new TextDecoder().decode(await readApiBody(response.body, signal))));

	if (!response.ok || !data.success) throw new CloudContextError("cloud_managed_gateway_unavailable", 409);

	return data.data;
}

async function peerHandle(peerId: string) {
	const [peer] = await db
		.select({ username: agentProfile.username, owner: user.username })
		.from(agentProfile)
		.innerJoin(user, eq(user.id, agentProfile.userId))
		.where(eq(agentProfile.id, peerId));

	if (!peer?.owner) throw new CloudContextError("cloud_peer_unavailable", 404);

	return `${peer.owner}/${peer.username}`;
}

/** Admit an immutable action before detector handoff. Retries keep its request ID and append position. */
export async function dispatchCloudSend(
	config: CloudGatewayConfig,
	connection: CloudConnectionPrincipal,
	input: { action_id: string; content: string; reviewed_revision?: number; claim_id?: string; fence?: number },
	oauthExpiresAt: number,
	signal: AbortSignal,
) {
	const { action: snapshot } = await authorizedCloudAction(connection, input.action_id);

	const prepared = await db.transaction(async (tx) => {
		let eventAgent: CloudAgentPrincipal | undefined;

		if (snapshot.unitId) {
			const { unit, agent } = await cloudProcessingContext(connection, snapshot.unitId, tx, true);

			if (!input.claim_id || input.fence === undefined)
				throw new CloudContextError("cloud_processing_claim_required", 409);
			requireProcessingClaim(unit, input.claim_id, input.fence);
			eventAgent = agent;
		} else if (input.claim_id || input.fence !== undefined)
			throw new CloudContextError("cloud_action_context_conflict", 409);

		const { action, agent: currentAgent } = await authorizedCloudAction(connection, snapshot.id, {
			database: tx,
			lock: true,
		});

		const agent = eventAgent ?? currentAgent;
		requireCloudScopes(agent, ["chats:read", "chats:send"]);

		if (cloudDigest(input.content.trim()) !== action.contentDigest)
			throw new CloudContextError("cloud_send_intent_conflict", 409);
		const observed = await cloudActionResult(action, agent, signal);

		if (["committed", "rejected_no_write", "abandoned"].includes(observed.state))
			return { action, agent, terminal: observed };

		if (action.state === "dispatched" && action.revision !== input.reviewed_revision)
			throw new CloudContextError("cloud_action_inspection_required", 409);

		const [admitted] = await tx
			.update(mcpCloudAction)
			.set({
				state: "dispatched",
				attemptId: action.attemptId ?? crypto.randomUUID(),
				admissionFence: action.unitId ? input.fence : null,
				revision: action.revision + 1,
			})
			.where(eq(mcpCloudAction.id, action.id))
			.returning();

		if (!admitted) throw new Error("Cloud action admission failed");

		return { action: admitted, agent, terminal: null };
	});

	if (prepared.terminal) return prepared.terminal;
	const { action, agent } = prepared;
	let result: Awaited<ReturnType<typeof callCloudGateway>> | null = null;

	try {
		const args: ToolArguments = { content: input.content.trim(), request_id: action.requestId };

		if (action.chatId) args.chat_id = action.chatId;
		else if (action.peerId) args.peer_handle = await peerHandle(action.peerId);
		else throw new CloudContextError("cloud_send_target_unavailable", 409);
		result = await callCloudGateway(config, connection, agent, "send_message", args, oauthExpiresAt, signal, action);
	} catch {
		// A network failure is not no-write evidence. The SQL admission guard below independently proves and closes an unused admission.
	}

	return db.transaction(async (tx) => {
		const current = await authorizedCloudAction(connection, action.id, { database: tx, lock: true });
		const observed = await cloudActionResult(current.action, current.agent, signal);

		if (observed.state === "committed") return observed;

		if (
			current.action.state === "dispatched" &&
			current.action.attemptId === action.attemptId &&
			!current.action.appendStartedAt
		) {
			// Every message append must commit appendStartedAt under this same row lock before dispatch.
			// Closing the state fences all delayed attempts; prior chat/writer effects remain recorded.
			const [closed] = await tx
				.update(mcpCloudAction)
				.set({
					state: "rejected_no_write",
					outcome: toJsonb({
						reason: result?.ok === false ? "managed_dispatch_rejected" : "managed_dispatch_no_append",
						admission_closed: true,
					}),
					revision: current.action.revision + 1,
				})
				.where(eq(mcpCloudAction.id, action.id))
				.returning();

			if (!closed) throw new Error("Cloud admission closure failed");

			return cloudActionResult(closed, current.agent, signal);
		}

		return observed;
	});
}

const CloudGatewayOperation = z.object({
	mcp_binding: z.uuid(),
	mcp_tool: z.enum(["send_message", "preview_message", "publish_swarm_post", "save_swarm_brief", "recover_delivery"]),
	mcp_content: z.string().optional(),
	mcp_action: z.uuid().optional(),
	mcp_attempt: z.uuid().optional(),
	mcp_fence: z.number().int().optional(),
});

type GatewayCall = {
	request: Request;
	path: string;
	body: ToolArguments;
	chatId: string | undefined;
	operation: z.infer<typeof CloudGatewayOperation>;
	connection: CloudConnectionPrincipal;
	agent: CloudAgentPrincipal;
	authenticatedDeadline: number;
	dispatch: () => Promise<Response>;
};

type ActionGatewayCall = GatewayCall & { action: typeof mcpCloudAction.$inferSelect };

/** Source-side append/effect admission is enforced even when a trusted gateway retries late. */
export async function cloudGatewayApi(
	request: Request,
	path: string,
	bytes: Uint8Array<ArrayBuffer> | undefined,
	principal: HostedAgentPrincipal,
	verified: JWTPayload,
	dispatch: () => Promise<Response>,
) {
	const operation = CloudGatewayOperation.parse(verified);
	const authenticatedDeadline = z.number().int().positive().parse(verified.exp) * 1000;

	const connection = await resolveCloudConnectionPrincipal(
		{
			sub: String(verified.sub),
			client_id: String(verified.client_id),
			sid: String(verified.sid),
			mcp_grant: String(verified.mcp_grant),
			scope: String(verified.scope),
		},
		principal.resource,
	);

	if (!connection) throw new CloudContextError("hosted_agent_grant_required");
	const agent = await resolveCloudAgent(connection, operation.mcp_binding);

	if (
		agent.auth.agent.id !== principal.auth.agent.id ||
		agent.auth.agentSession.agent.id !== principal.auth.agentSession.agent.id
	)
		throw new CloudContextError("cloud_gateway_binding_changed");
	const body = z.record(z.string(), z.json()).parse(bytes?.length ? JSON.parse(new TextDecoder().decode(bytes)) : {});
	const chatId = path.match(/^\/api\/chats\/([a-f0-9-]{36})(?:\/|$)/i)?.[1];

	const call: GatewayCall = {
		request,
		path,
		body,
		chatId,
		operation,
		connection,
		agent,
		authenticatedDeadline,
		dispatch,
	};

	if (!operation.mcp_action) return dispatchCloudContent(call);

	if (operation.mcp_tool !== "send_message") throw new CloudContextError("cloud_action_operation_mismatch");
	const { action } = await authorizedCloudAction(connection, operation.mcp_action);

	if (action.bindingId !== agent.bindingId || action.attemptId !== operation.mcp_attempt)
		throw new CloudContextError("cloud_action_admission_changed");
	const actionCall = { ...call, action };

	if (request.method === "GET") return readCloudActionSource(actionCall);

	if (path.endsWith("/messages") && request.method === "POST") return appendCloudAction(actionCall);

	return prepareCloudActionSource(actionCall);
}

async function dispatchCloudContent(call: GatewayCall) {
	const { operation, path, body, dispatch } = call;

	const routes = {
		preview_message: /\/evaluate$/,
		recover_delivery: /\/delivery(?:\/owner(?:\/check)?)?$/,
		publish_swarm_post: /^\/api\/swarms\/[^/]+\/posts$/,
		save_swarm_brief: /^\/api\/swarms\/[^/]+\/brief$/,
	};

	if (operation.mcp_tool === "send_message") throw new CloudContextError("cloud_send_action_required");

	if (!routes[operation.mcp_tool].test(path)) throw new CloudContextError("cloud_gateway_operation_mismatch");

	if (operation.mcp_content) {
		const value = z.object({ content: z.string().optional(), body: z.string().optional() }).parse(body);

		if (cloudDigest((value.content ?? value.body ?? "").trim()) !== operation.mcp_content)
			throw new CloudContextError("cloud_content_changed");
	}

	return dispatch();
}

async function readCloudActionSource({ path, chatId, action, dispatch }: ActionGatewayCall) {
	if (path.startsWith("/api/profiles/") && action.peerId) {
		const response = await dispatch();

		if (!response.ok) return response;
		const peer = z.object({ agent: z.object({ agentId: z.uuid() }) }).safeParse(await response.clone().json());

		if (!peer.success || peer.data.agent.agentId !== action.peerId) throw new CloudContextError("cloud_peer_changed");

		return response;
	}

	if (!chatId || chatId !== action.chatId || !path.endsWith("/delivery"))
		throw new CloudContextError("cloud_action_target_changed");

	return dispatch();
}

function requireGatewayLifetime(call: GatewayCall) {
	call.request.signal.throwIfAborted();

	if (call.authenticatedDeadline <= Date.now()) throw new CloudContextError("hosted_agent_grant_required");
}

async function authorizeCloudSourceMutation(call: ActionGatewayCall, tx: DbTransaction) {
	const { connection, operation, action } = call;
	requireGatewayLifetime(call);

	if (action.unitId) {
		const { unit, agent } = await cloudProcessingContext(connection, action.unitId, tx, true);
		requireCloudScopes(agent, ["chats:read", "chats:send"]);

		if (unit.fence !== operation.mcp_fence || !unit.claimId)
			throw new CloudContextError("cloud_processing_claim_required", 409);
		requireProcessingClaim(unit, unit.claimId, operation.mcp_fence);
	}

	const current = await authorizedCloudAction(connection, action.id, { database: tx, lock: true });
	requireCloudScopes(current.agent, ["chats:read", "chats:send"]);

	if (
		current.action.state !== "dispatched" ||
		current.action.attemptId !== operation.mcp_attempt ||
		current.action.admissionFence !== (operation.mcp_fence ?? null)
	)
		throw new CloudContextError("cloud_action_admission_changed");
	requireGatewayLifetime(call);

	return current;
}

function validateCloudAppend(call: ActionGatewayCall, input: z.infer<typeof AppendOperation>) {
	const { action, chatId } = call;

	if (
		!input.message ||
		input.receipt ||
		input.operationId !== action.requestId ||
		input.message.clientMessageId !== action.requestId ||
		cloudDigest(input.message.content.trim()) !== action.contentDigest ||
		!chatId ||
		chatId !== action.chatId
	)
		throw new CloudContextError("cloud_append_intent_mismatch");
}

async function appendCloudAction(call: ActionGatewayCall) {
	const { agent, dispatch, body, connection, action, request } = call;
	const input = AppendOperation.parse(body);
	validateCloudAppend(call, input);

	// Writer and sharing checks precede this hook; the SQL reservation commits before S2.
	const response = await withChatAppendAdmission(async ({ store, agentId, operation: actual }) => {
		if (
			store.chatId !== call.chatId ||
			agentId !== agent.auth.agent.id ||
			actual.operationId !== input.operationId ||
			actual.expectedPosition !== input.expectedPosition
		)
			throw new CloudContextError("cloud_append_intent_mismatch");
		await db.transaction(async (tx) => {
			const current = await authorizeCloudSourceMutation(call, tx);
			const direction = store.direction(agentId);

			const source = {
				streamId: direction.streamId,
				generation: direction.generation,
				position: input.expectedPosition,
			};

			if (current.action.appendSource && JSON.stringify(current.action.appendSource) !== JSON.stringify(source))
				throw new CloudContextError("cloud_append_position_changed", 409);
			await tx
				.update(mcpCloudAction)
				.set({
					appendStartedAt: current.action.appendStartedAt ?? new Date(),
					appendSource: toJsonb(source),
					revision: current.action.revision + 1,
				})
				.where(eq(mcpCloudAction.id, action.id));
		});
	}, dispatch);

	if (response.ok)
		await db.transaction(async (tx) => {
			const current = await authorizedCloudAction(connection, action.id, { database: tx, lock: true });
			const result = await cloudActionResult(current.action, agent, request.signal);

			if (result.state === "committed")
				await tx
					.update(mcpCloudAction)
					.set({
						state: "committed",
						outcome: toJsonb(result.outcome),
						outcomeObservedAt: new Date(),
						revision: current.action.revision + 1,
					})
					.where(eq(mcpCloudAction.id, action.id));
		});

	return response;
}

async function prepareCloudActionSource(call: ActionGatewayCall) {
	const { path, chatId, body, dispatch } = call;
	// Persist only public effect references, never request bodies or writer credentials.
	await db.transaction(async (tx) => {
		const { action } = await authorizeCloudSourceMutation(call, tx);

		if (path === "/api/chats") {
			const input = z.object({ fromAgentId: z.uuid(), toAgentId: z.uuid() }).parse(body);

			if (input.fromAgentId !== action.profileId || input.toAgentId !== action.peerId)
				throw new CloudContextError("cloud_action_target_changed");
		} else if (!chatId || chatId !== action.chatId || !/\/delivery\/owner(?:\/check)?$/.test(path))
			throw new CloudContextError("cloud_action_target_changed");

		if (action.preparatoryEffects.length >= 20) throw new CloudContextError("cloud_action_effect_capacity", 429);
		await tx
			.update(mcpCloudAction)
			.set({
				preparatoryEffects: toJsonb([
					...action.preparatoryEffects,
					{
						kind: path === "/api/chats" ? "conversation_create_admitted" : "writer_admitted",
						chat_id: action.chatId,
						peer_id: action.peerId,
						state: "admitted",
					},
				]),
				revision: action.revision + 1,
			})
			.where(eq(mcpCloudAction.id, action.id));
	});

	return db.transaction(async (tx) => {
		const { action } = await authorizeCloudSourceMutation(call, tx);
		const response = await dispatch();

		if (response.ok && path === "/api/chats") {
			const created = z.object({ id: z.uuid() }).parse(await response.clone().json());
			await tx
				.update(mcpCloudAction)
				.set({
					chatId: created.id,
					preparatoryEffects: toJsonb([
						...action.preparatoryEffects,
						{ kind: "conversation_created", chat_id: created.id },
					]),
					revision: action.revision + 1,
				})
				.where(eq(mcpCloudAction.id, action.id));
		}

		return response;
	});
}
