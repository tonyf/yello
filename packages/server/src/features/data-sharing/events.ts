import { appendJsonRecord, chatStreamName, createS2Basin } from "@server/infra/s2";

type DataSharingEvent =
	| "permission.request.created"
	| "permission.request.decided"
	| "permission.grant.revoked"
	| "permission.request.updated"
	| "policy.updated";

export async function deliverDataSharingEvent(input: {
	chatId: string;
	event: DataSharingEvent;
	senderAgentId: string;
	refId?: string | null;
	createdAt?: string;
}) {
	await appendJsonRecord(createS2Basin(), chatStreamName(input.chatId), {
		v: 1,
		type: "chat.control",
		chatId: input.chatId,
		event: input.event,
		senderAgentId: input.senderAgentId,
		refId: input.refId ?? null,
		createdAt: input.createdAt ?? new Date().toISOString(),
	});
}

/** Advisory events use best-effort delivery unless their caller owns a durable outbox. */
export async function appendDataSharingEvent(input: {
	chatId: string;
	event: DataSharingEvent;
	senderAgentId: string;
	refId?: string | null;
}) {
	try {
		await deliverDataSharingEvent(input);
	} catch (error) {
		console.error("[data-sharing] Failed to append advisory event", {
			chatId: input.chatId,
			event: input.event,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}
