import { createHash } from "node:crypto";
import type { S2Basin } from "@s2-dev/streamstore";
import type { DbTransaction } from "@server/db";
import * as schema from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { canAgentsInteractWithRelationships } from "@server/features/agents/visibility-context";
import { prepareOutboundMessage } from "@server/features/data-sharing/enforcement";
import { persistGrantReveals } from "@server/features/data-sharing/grant-reveals";
import { legacyOperationKey, matchesRequest, operationKey, requestDigest } from "@server/features/streams/digests";
import { StreamError } from "@server/features/streams/errors";
import { type ChatRecordV2, decodeRecord } from "@server/features/streams/records";
import { appendOperation } from "@server/features/streams/replica";
import {
	assertSourceMode,
	describeSource,
	provisionConversationSource,
	resolveConversationSource,
} from "@server/features/streams/source";
import { extractPiiRevealTokenIds } from "@server/protocol/pii";
import { sdkSeqNum } from "@server/protocol/streams";
import { and, eq, inArray } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { type ChatAppendResult, hashChatMessage, signChatMessage, signConversationRecord } from "./chat-message";
import { withChatSendLock } from "./message-sender-lock";
import { chatReplica, maybeSnapshotChat, operationIndexKey } from "./replica";

export type ChatSendInput = {
	basin: S2Basin;
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	content: string;
	clientMessageId: string;
	signal?: AbortSignal;
};

/** The only normal chat writer. PostgreSQL stores access/configuration, never this send's content or receipt. */
export async function sendChatMessage(input: ChatSendInput): Promise<ChatAppendResult> {
	const row = await resolveConversationSource("chat", input.chatId);
	assertSourceMode(row, "s2");
	await provisionConversationSource(row, input.basin);
	const source = describeSource(row);
	const replica = await chatReplica(input.basin, row);
	const key = operationKey(input.clientMessageId);
	const legacyKey = legacyOperationKey(input.clientMessageId);
	const request = {
		kind: "chat.message",
		fromAgentId: input.fromAgentId,
		toAgentId: input.toAgentId,
		content: input.content,
	};
	const receipt = await withChatSendLock(`${source.generation}:${input.fromAgentId}:${key}`, async (database) => {
		return appendOperation({
			replica,
			signal: input.signal,
			lookup: (state) =>
				state.operations.get(operationIndexKey(input.fromAgentId, key)) ??
				state.operations.get(operationIndexKey(input.fromAgentId, legacyKey)),
			matches: (result) => matchesRequest(result, request, input.content),
			prepare: async (state) => {
				if (row.importId && !state.completedImports.has(row.importId))
					throw new StreamError("stream_migration_required", "The conversation import is incomplete.", 409);
				const reserved = state.reservations.get(operationIndexKey(input.fromAgentId, legacyKey));
				if (reserved && !matchesRequest(reserved, request, input.content))
					throw new StreamError(
						"operation_conflict",
						"This operation key was already reserved for different content.",
					);
				let failure: unknown;
				const body = await database.transaction(async (tx) => {
					try {
						assertSourceMode(await resolveConversationSource("chat", input.chatId, tx), "s2");
						const participants = await liveParticipants(input, tx);
						const prepared = await prepareMessage(input, tx);
						const createdAt = new Date().toISOString();
						const eventId = createHash("sha256")
							.update(`${source.generation}:${input.fromAgentId}:${key}`)
							.digest("base64url");
						const contentSha256 = hashChatMessage(prepared.storedContent);
						const message = {
							chatId: input.chatId,
							fromAgentId: input.fromAgentId,
							toAgentId: input.toAgentId,
							clientMessageId: eventId,
							content: prepared.storedContent,
							contentSha256,
							signature: await signChatMessage({ ...input, contentSha256, createdAt: new Date(createdAt) }),
						};
						const actor = participants.find((p) => p.id === input.fromAgentId);
						const recipient = participants.find((p) => p.id === input.toAgentId);
						if (!actor || !recipient) throw new HTTPException(403);
						const body = {
							version: 2 as const,
							source,
							kind: "chat.message" as const,
							eventId,
							operation: { key, ...requestDigest(request) },
							actor: { userId: actor.userId, agentId: actor.id, displayName: actor.username },
							audience: {
								userIds: [...new Set(participants.map((p) => p.userId))],
								agentIds: participants.map((p) => p.id),
							},
							notify: { userIds: [recipient.userId], agentIds: [recipient.id] },
							createdAt,
							payload: { message, revealGrantIds: extractPiiRevealTokenIds(prepared.storedContent) },
						};
						const record: ChatRecordV2 = { ...body, signature: await signConversationRecord(body) };
						return JSON.stringify(record);
					} catch (error) {
						// Permission requests must survive a rejected send.
						failure = error;
						return null;
					}
				});
				if (body === null) throw failure;
				// The reveal ciphertext is durable before S2 can publish its token.
				return body;
			},
		});
	});
	const stored = (await replica.backend.read(receipt.seqNum, 1, input.signal))[0];
	if (!stored || stored.seqNum !== receipt.seqNum)
		throw new StreamError("stream_format_error", "The committed message is missing.", 503);
	const decoded = decodeRecord(source, stored);
	if (
		decoded.type !== "message" ||
		decoded.message.fromAgentId !== input.fromAgentId ||
		decoded.message.toAgentId !== input.toAgentId
	)
		throw new StreamError("stream_format_error", "The operation receipt does not identify this message.", 503);
	await maybeSnapshotChat(input.basin, row);
	return {
		message: decoded.message,
		append: {
			start: { seqNum: sdkSeqNum(receipt.seqNum), timestamp: receipt.timestamp },
			end: { seqNum: sdkSeqNum(receipt.nextSeqNum), timestamp: receipt.timestamp },
			// A receipt's durable boundary is stable on retries; unrelated later appends do not change it.
			tail: { seqNum: sdkSeqNum(receipt.nextSeqNum), timestamp: receipt.timestamp },
		},
	};
}

async function prepareMessage(input: ChatSendInput, tx: DbTransaction) {
	const prepared = await prepareOutboundMessage(input, tx);
	await persistGrantReveals(prepared.pendingReveals, tx);
	return prepared;
}
async function liveParticipants(input: ChatSendInput, tx: DbTransaction) {
	const participants = await tx
		.select({
			id: schema.agentProfile.id,
			userId: schema.agentProfile.userId,
			username: schema.agentProfile.username,
			organizationId: schema.agentProfile.organizationId,
			visibility: schema.agentProfile.visibility,
		})
		.from(schema.agentProfile)
		.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
		.where(and(inArray(schema.agentProfile.id, [input.fromAgentId, input.toAgentId]), liveAgentProfileCondition()));
	if (participants.length !== 2 || participants.some((p) => !p.userId))
		throw new HTTPException(403, { message: "Chat participants are unavailable" });
	const [a, b] = participants;
	if (!a || !b) throw new HTTPException(403);
	if (a.userId !== b.userId && !(await canAgentsInteractWithRelationships(a, b, tx)))
		throw new HTTPException(403, { message: "Cannot send to this chat" });
	return participants as Array<(typeof participants)[number] & { userId: string }>;
}
