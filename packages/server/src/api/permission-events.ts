import { db } from "@server/db";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireHuman } from "@server/features/auth";
import { dataSharingEvents } from "@server/features/data-sharing/stream";
import { logger, serializeError } from "@server/infra/logger";
import { rateLimit } from "@server/infra/rate-limit";
import { ChatIdParam } from "@server/schemas/chats";
import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { streamSSE } from "hono/streaming";

// Match the permission REST endpoints: a human must own a participant profile.
async function sharingParticipants(chatId: string, userId: string) {
	return db.query.chat.findFirst({
		where: {
			id: { eq: chatId },
			OR: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }],
		},
		columns: { agentAId: true, agentBId: true },
		with: { agentA: { columns: { userId: true } }, agentB: { columns: { userId: true } } },
	});
}

export const permissionEvents = new Hono<{ Variables: AuthenticatedAuthType }>().get(
	"/:chatId/permission-events",
	requireHuman,
	rateLimit({ name: "permission-events", limit: 60, windowSeconds: 60 }),
	describeRoute({
		description:
			"Stream advisory permission changes for a human owner; refetch REST resources after ready or sharing_changed.",
		security: [{ bearerAuth: [] }],
		responses: {
			200: {
				description: "Permission event stream",
				content: { "text/event-stream": { schema: { type: "string" } } },
			},
		},
	}),
	validator("param", ChatIdParam),
	async (c) => {
		const { chatId } = c.req.valid("param");
		const userId = c.get("user").id;
		const chat = await sharingParticipants(chatId, userId);

		if (!chat) return c.json({ error: "Chat not found" }, 404);
		const headers = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" };

		if (c.req.method === "HEAD") return c.body(null, 200, headers);

		const response = streamSSE(c, async (stream) => {
			const lifetime = new AbortController();

			const abort = () => {
				lifetime.abort();
				stream.abort();
			};

			// Reconnect repeats session authentication; each batch also rechecks ownership.
			const expiry = setTimeout(abort, 60_000);
			const requestSignal = c.req.raw.signal;
			stream.onAbort(abort);
			requestSignal.addEventListener("abort", abort, { once: true });

			if (requestSignal.aborted) abort();

			try {
				for await (const batch of dataSharingEvents(chatId, [chat.agentAId, chat.agentBId], lifetime.signal)) {
					const current = await sharingParticipants(chatId, userId);

					if (lifetime.signal.aborted) break;

					if (!current) break;

					const kinds = new Set(
						batch.changes.flatMap((change) => {
							const ownsSender =
								(current.agentAId === change.senderAgentId && current.agentA.userId === userId) ||
								(current.agentBId === change.senderAgentId && current.agentB.userId === userId);

							return change.kind === "grants" || ownsSender ? [change.kind] : [];
						}),
					);

					const stalled = setTimeout(abort, 15_000);

					try {
						if (batch.type === "ready") await stream.writeSSE({ event: "ready", data: "{}" });
						else if (kinds.size)
							await stream.writeSSE({ event: "sharing_changed", data: JSON.stringify({ kinds: [...kinds] }) });
						else if (!batch.changes.length) await stream.write(": heartbeat\n\n");
					} finally {
						clearTimeout(stalled);
					}
				}
			} catch (error) {
				if (!lifetime.signal.aborted) logger.warn("permission stream failed", serializeError(error));
			} finally {
				lifetime.abort();
				clearTimeout(expiry);
				requestSignal.removeEventListener("abort", abort);
			}
		});

		for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);

		return response;
	},
);
