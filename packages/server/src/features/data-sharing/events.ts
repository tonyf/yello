import { appendJsonRecord, chatStreamName, createS2Basin } from "@server/infra/s2";

export const DATA_SHARING_EVENTS = [
	"permission.request.created",
	"permission.request.decided",
	"permission.grant.revoked",
	"policy.updated",
] as const;

export type DataSharingEvent = (typeof DATA_SHARING_EVENTS)[number];

/** Advisory invalidation only: delivery failure never rolls back authoritative database state. */
export async function appendDataSharingEvent(input: {
	chatId: string;
	event: DataSharingEvent;
	senderAgentId: string;
	refId?: string | null;
}) {
	try {
		await appendJsonRecord(createS2Basin(), chatStreamName(input.chatId), {
			v: 1,
			type: "chat.control",
			...input,
			refId: input.refId ?? null,
			createdAt: new Date().toISOString(),
		});
	} catch (error) {
		console.error("[data-sharing] Failed to append advisory event", {
			chatId: input.chatId,
			event: input.event,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}
