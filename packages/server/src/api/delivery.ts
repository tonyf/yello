import { db } from "@server/db";
import { chat } from "@server/db/schema";
import { type AgentAuthType, requireAgent, requireAgentCapability, requireAuth } from "@server/features/auth";
import { authorizeDelivery } from "@server/features/delivery/authorization";
import { DeliveryError } from "@server/features/delivery/errors";
import { describeSource, streamSource, validateSource } from "@server/features/delivery/source";
import { subscriptionEvents, validateSources } from "@server/features/delivery/subscription";
import { type ChatStore, useChatStore } from "@server/infra/s2";
import { type DeliveryStreamEvent, DeliveryStreamRequest, MAX_DELIVERY_SOURCES } from "@server/protocol/delivery";
import { eq, or } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type SSEStreamingApi, streamSSE } from "hono/streaming";
import { describeRoute, validator } from "hono-openapi";

/** Tokens were verified by auth middleware. Their expiry only shortens this connection's lifetime. */
function connectionLifetime(authorization: string | undefined) {
	try {
		const payload = authorization?.split(" ")[1]?.split(".")[1];
		const exp = payload ? JSON.parse(Buffer.from(payload, "base64url").toString()).exp : undefined;
		if (typeof exp === "number" && Number.isFinite(exp))
			return Math.max(0, Math.min(60_000, exp * 1000 - Date.now()));
	} catch {
		/* Authentication already rejects invalid credentials. */
	}
	return 60_000;
}

function errorEvent(error: unknown): DeliveryStreamEvent {
	if (error instanceof DeliveryError)
		return {
			type: "error",
			code: error.code,
			message: error.message,
			retryable: error.status >= 500,
			chatId: error.chatId,
		};
	return {
		type: "error",
		code: "delivery_unavailable",
		message: "Delivery interrupted. Resume from saved checkpoints.",
		retryable: true,
	};
}

/** A stalled reader cannot retain its upstream subscriptions indefinitely. */
async function writeEvent(stream: SSEStreamingApi, event: DeliveryStreamEvent) {
	const timer = setTimeout(() => stream.abort(), 15_000);
	try {
		await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
	} finally {
		clearTimeout(timer);
	}
}

const app = new Hono<{ Variables: AgentAuthType & ChatStore }>()
	.use(
		"*",
		requireAuth,
		requireAgent,
		requireAgentCapability("chats:read", false),
		requireAgentCapability("chats:list", false),
	)
	.onError((error, c) => {
		if (error instanceof DeliveryError)
			return c.json({ error: error.code, message: error.message, chatId: error.chatId }, error.status);
		throw error;
	})
	.post(
		"/stream",
		useChatStore,
		bodyLimit({ maxSize: 32 * 1024 }),
		describeRoute({
			description:
				"Subscribe to incoming messages across this agent identity's chats, resuming independent client checkpoints.",
			responses: {
				200: {
					description:
						"Streams delivery state and message batches. After streaming starts, terminal errors arrive as SSE events.",
					content: { "text/event-stream": { schema: { type: "string" } } },
				},
			},
		}),
		validator("json", DeliveryStreamRequest),
		async (c) => {
			const request = c.req.valid("json");
			const identityId = c.get("agent").id;
			const runtimeId = c.get("agentSession").agent.id;
			const authorize = () => authorizeDelivery(runtimeId, c.get("user").id, identityId);
			const list = async () =>
				(
					await db
						.select({ id: chat.id })
						.from(chat)
						.where(or(eq(chat.agentAId, identityId), eq(chat.agentBId, identityId)))
						.orderBy(chat.id)
						.limit(MAX_DELIVERY_SOURCES + 1)
				).map((row) => row.id);
			await authorize();
			const ids = await list();
			validateSources(ids, request.checkpoints);
			await authorize();
			const abort = new AbortController();
			const stop = () => abort.abort();
			c.req.raw.signal.addEventListener("abort", stop, { once: true });
			if (c.req.raw.signal.aborted) stop();
			const timeout = setTimeout(
				() =>
					abort.abort(
						new DeliveryError("delivery_reconnect", "Refresh authorization and resume saved checkpoints", 503),
					),
				connectionLifetime(c.req.header("authorization")),
			);
			const signal = abort.signal;
			const basin = c.get("basin");
			c.header("Cache-Control", "no-cache, no-transform");
			c.header("X-Accel-Buffering", "no");
			return streamSSE(c, async (stream) => {
				stream.onAbort(stop);
				const events = subscriptionEvents(
					{
						identityId,
						runtimeId,
						authorize,
						list,
						describe: (id) => describeSource(basin, id, signal),
						validate: (cursor) => validateSource(basin, cursor, signal),
						read: (cursor) => streamSource(basin, identityId, cursor, signal),
					},
					request,
					ids,
					signal,
				);
				try {
					for await (const event of events) {
						signal.throwIfAborted();
						await writeEvent(stream, event);
					}
				} catch (error) {
					if (!c.req.raw.signal.aborted && !stream.aborted) {
						await writeEvent(stream, errorEvent(signal.reason instanceof DeliveryError ? signal.reason : error));
					}
				} finally {
					abort.abort();
					clearTimeout(timeout);
					c.req.raw.signal.removeEventListener("abort", stop);
					await events.return(undefined);
				}
			});
		},
	);
export default app;
