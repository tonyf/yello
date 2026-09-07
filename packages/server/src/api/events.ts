import { db } from "@server/db";
import { type AgentAuthType, agentHasCapability, requireAgent, requireAuth } from "@server/features/auth";
import { createEventAuthorization } from "@server/features/events/authorization";
import {
	assertEventRoute,
	disconnectEventRoute,
	listEventRoutes,
	registerEventRoute,
} from "@server/features/events/routes";
import {
	authorizeEventSource,
	type EventCaller,
	openEventSource,
	readAgentEvents,
	readEventRecord,
} from "@server/features/events/store";
import { createAgentEventStream } from "@server/features/events/stream";
import { assertReadablePosition } from "@server/features/streams/backend";
import { rateLimit } from "@server/infra/rate-limit";
import { compareSeqNum, SeqNumSchema } from "@server/protocol/streams";
import {
	EventPageResponse,
	EventQuery,
	EventRecordQuery,
	EventRouteParam,
	EventRouteRegistrationInput,
	EventSourceQuery,
	EventStreamQuery,
} from "@server/schemas/events";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { describeRoute, resolver, validator } from "hono-openapi";

const app = new Hono<{ Variables: AgentAuthType }>()
	.use("*", requireAuth, requireAgent)
	.use(
		"*",
		rateLimit({
			name: "agent-events",
			limit: 120,
			windowSeconds: 60,
			keyFn: (c) => `agent:${c.get("agent").id}:${c.get("agentSession").agent.id}`,
		}),
	)

	.post("/routes", validator("json", EventRouteRegistrationInput), async (c) => {
		const caller = eventCaller(c.get("agentSession"), c.get("agent").id);
		return c.json(await registerEventRoute(caller, c.req.valid("json"), c.req.raw.signal));
	})
	.get("/routes", async (c) =>
		c.json({ routes: await listEventRoutes(eventCaller(c.get("agentSession"), c.get("agent").id)) }),
	)
	.delete("/routes/:routeId", validator("param", EventRouteParam), async (c) =>
		c.json(
			await disconnectEventRoute(
				eventCaller(c.get("agentSession"), c.get("agent").id),
				c.req.valid("param").routeId,
				c.req.header("x-yello-route-token"),
			),
		),
	)
	.get("/source", validator("query", EventSourceQuery), async (c) => {
		const caller = eventCaller(c.get("agentSession"), c.get("agent").id);
		const { source, backend } = await openEventSource(caller, c.req.valid("query"));
		return c.json({ source, tailNextSeqNum: await backend.tail(c.req.raw.signal) });
	})
	.get("/record", validator("query", EventRecordQuery), async (c) => {
		const caller = eventCaller(c.get("agentSession"), c.get("agent").id),
			query = c.req.valid("query");
		if (query.routeId) {
			const route = await assertEventRoute(caller, query.routeId, c.req.header("x-yello-route-token"), query);
			if (compareSeqNum(query.seqNum, route.startNextSeqNum) < 0) throw new HTTPException(400);
		}
		return c.json(await readEventRecord(caller, query.seqNum, query, c.req.raw.signal));
	})
	.get(
		"/",
		describeRoute({
			description:
				"Read bounded references from one canonical S2 source. Sequence numbers are exact decimal strings.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Event page",
					content: { "application/json": { schema: resolver(EventPageResponse) } },
				},
			},
		}),
		validator("query", EventQuery),
		async (c) => {
			const caller = eventCaller(c.get("agentSession"), c.get("agent").id),
				query = c.req.valid("query");
			const route = query.routeId
				? await assertEventRoute(caller, query.routeId, c.req.header("x-yello-route-token"), query)
				: null;
			const after = query.after ?? route?.startNextSeqNum;
			if (route && after !== undefined && compareSeqNum(after, route.startNextSeqNum) < 0)
				throw new HTTPException(400, { message: "Checkpoint precedes the approved route start." });
			return c.json(await readAgentEvents(caller, after, query, c.req.raw.signal));
		},
	)
	.get(
		"/stream",
		describeRoute({
			description:
				"Follow one source for an approved machine and session. Reconnect with the exact next sequence number; reads never acknowledge delivery.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Event stream", content: { "text/event-stream": { schema: { type: "string" } } } },
			},
		}),
		validator("query", EventStreamQuery),
		async (c) => {
			const query = c.req.valid("query"),
				caller = eventCaller(c.get("agentSession"), c.get("agent").id);
			if (!query.routeId) throw new HTTPException(400);
			const routeId = query.routeId,
				token = c.req.header("x-yello-route-token");
			const route = await assertEventRoute(caller, routeId, token, query);
			const rawAfter = c.req.header("last-event-id") ?? query.after ?? route.startNextSeqNum;
			const parsed = SeqNumSchema.safeParse(rawAfter);
			if (!parsed.success || compareSeqNum(parsed.data, route.startNextSeqNum) < 0)
				throw new HTTPException(400, { message: "Invalid event checkpoint" });
			const after = parsed.data,
				{ source, backend } = await openEventSource(caller, query);
			await assertReadablePosition(backend, after, c.req.raw.signal);
			const revalidate = await createEventAuthorization(c.get("agentSession"), c.req.header("authorization"));
			return new Response(
				createAgentEventStream({
					after,
					source,
					signal: c.req.raw.signal,
					follow: (from, signal) => backend.follow(from, signal),
					authorize: async () => {
						const session = await revalidate();
						const profile = await db.query.agentProfile.findFirst({
							where: { id: { eq: caller.agentId }, agentAuthId: { eq: session.agent.id } },
						});
						if (!profile || profile.userId !== caller.userId) throw new HTTPException(401);
						const current = eventCaller(session, profile.id);
						await assertEventRoute(current, routeId, token, query);
						await authorizeEventSource(current, query);
						return current;
					},
				}),
				{
					headers: {
						"content-type": "text/event-stream; charset=utf-8",
						"cache-control": "no-cache, no-transform",
						"x-accel-buffering": "no",
					},
				},
			);
		},
	);

function eventCaller(session: AgentAuthType["agentSession"], agentId: string): EventCaller {
	const chats = agentHasCapability(session.agent, "chats:read");
	const swarms = agentHasCapability(session.agent, "swarms:read");
	if (!chats && !swarms) throw new HTTPException(403, { message: "Requires chats:read or swarms:read" });
	return {
		agentId,
		userId: session.userId ?? "",
		authHostId: session.agent.hostId,
		authRuntimeId: session.agent.id,
		chats,
		swarms,
	};
}

export default new Hono<{ Variables: AgentAuthType }>().route("/v2", app).route("/", app);
