import { createHash, timingSafeEqual } from "node:crypto";
import { db } from "@server/db";
import * as s from "@server/db/schema";
import { assertReadablePosition } from "@server/features/streams/backend";
import { StreamError } from "@server/features/streams/errors";
import { swarmEventBackend } from "@server/features/swarms/event-backend";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import type { EventRouteDestination, EventRouteRegistration } from "@server/protocol/events";
import { sameSource } from "@server/protocol/streams";
import { and, eq, lt, or, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { type EventCaller, type EventFilter, openEventSource, sourceFilter } from "./store";

type Route = typeof s.agentEventRoute.$inferSelect;
function digest(token: string) {
	return createHash("sha256").update(token).digest("hex");
}
function tokenMatches(route: Route, token: string | undefined) {
	if (!token || !/^[a-f0-9]{64}$/.test(token)) return false;
	return timingSafeEqual(Buffer.from(route.tokenHash, "hex"), Buffer.from(digest(token), "hex"));
}
function destination(route: Route): EventRouteDestination {
	if (route.startNextSeqNum === null)
		throw new StreamError(
			"stream_migration_required",
			"This older route has no durable approval boundary. Disconnect it and approve a new route with an explicit recovery position.",
			409,
		);
	return {
		version: 2,
		source: { kind: route.scopeKind, id: route.scopeId, generation: route.sourceGeneration },
		id: route.id,
		agentId: route.agentId,
		hostId: route.hostId,
		harness: route.harness,
		sessionId: route.sessionId,
		contextHash: route.contextHash,
		...(route.scopeKind === "chat" ? { chatId: route.scopeId } : { swarmId: route.scopeId }),
		startNextSeqNum: route.startNextSeqNum,
		active: route.active,
		createdAt: route.createdAt.toISOString(),
		lastSeenAt: route.lastSeenAt.toISOString(),
	};
}
function conflict() {
	return new HTTPException(409, {
		res: Response.json(
			{
				error: "event_route_conflict",
				message:
					"This agent and scope, or destination session, already has an approved route. Keep its current machine and session, or disconnect it there before approving a replacement.",
			},
			{ status: 409 },
		),
	});
}

/** Serialized reservation is global across API instances and every machine. Retries are idempotent. */
export async function registerEventRoute(caller: EventCaller, input: EventRouteRegistration, signal?: AbortSignal) {
	signal?.throwIfAborted();
	if (!caller.authHostId) throw new HTTPException(403, { message: "An authenticated host is required." });
	const authHostId = caller.authHostId;
	const { source, backend } = await openEventSource(caller, sourceFilter(input.source));
	if (!sameSource(source, input.source))
		throw new StreamError("source_generation_mismatch", "Conversation generation changed.", 409);
	const route = await db
		.transaction(async (tx) => {
			// Lock both audiences in a stable order, including empty reservations. Unique indexes
			// remain the final constraint for independent agents targeting the same session.
			const lockKeys = [
				`agent:${caller.agentId}`,
				`session:${caller.userId}:${input.hostId}:${input.harness}:${input.sessionId}`,
			].sort();
			for (const key of lockKeys) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
			signal?.throwIfAborted();
			if (caller.authRuntimeId) {
				const profile = await tx.query.agentProfile.findFirst({
					where: { id: { eq: caller.agentId }, agentAuthId: { eq: caller.authRuntimeId } },
				});
				if (!profile) throw new HTTPException(403, { message: "Agent runtime binding changed." });
			}
			const [existing] = await tx
				.select()
				.from(s.agentEventRoute)
				.where(eq(s.agentEventRoute.id, input.id))
				.for("update");
			if (existing) {
				assertRegistration(existing, caller, input);
				await tx
					.update(s.agentEventRoute)
					.set({ lastSeenAt: new Date() })
					.where(eq(s.agentEventRoute.id, existing.id));
				return existing;
			}
			const scopeKind = input.source.kind;
			const scopeId = input.source.id;
			if (!scopeId) throw new HTTPException(400);
			const [occupied] = await tx
				.select({ id: s.agentEventRoute.id })
				.from(s.agentEventRoute)
				.where(
					and(
						eq(s.agentEventRoute.active, true),
						or(
							and(
								eq(s.agentEventRoute.agentId, caller.agentId),
								eq(s.agentEventRoute.scopeKind, scopeKind),
								eq(s.agentEventRoute.scopeId, scopeId),
							),
							and(
								eq(s.agentEventRoute.userId, caller.userId),
								eq(s.agentEventRoute.hostId, input.hostId),
								eq(s.agentEventRoute.harness, input.harness),
								eq(s.agentEventRoute.sessionId, input.sessionId),
							),
						),
					),
				);
			if (occupied) throw conflict();
			// Commit the approval boundary with the reservation. A crash can leave neither
			// committed, or both committed, but never a reservation whose tail drifts on retry.
			const approvalBackend = source.kind === "swarm" ? swarmEventBackend(source, tx) : backend;
			const start = input.startNextSeqNum ?? (await approvalBackend.tail(signal));
			await assertReadablePosition(approvalBackend, start, signal);
			signal?.throwIfAborted();
			const [created] = await tx
				.insert(s.agentEventRoute)
				.values({
					id: input.id,
					userId: caller.userId,
					agentId: caller.agentId,
					hostId: input.hostId,
					authHostId,
					harness: input.harness,
					sessionId: input.sessionId,
					contextHash: input.contextHash,
					scopeKind,
					scopeId,
					tokenHash: digest(input.token),
					sourceGeneration: input.source.generation,
					startNextSeqNum: start,
				})
				.returning();
			if (!created) throw new Error("Missing route reservation");
			return created;
		})
		.catch((error) => {
			if (isUniqueViolation(error)) throw conflict();
			throw error;
		});
	return destination(route);
}
function assertRegistration(route: Route, caller: EventCaller, input: EventRouteRegistration) {
	if (
		!route.active ||
		route.userId !== caller.userId ||
		route.agentId !== caller.agentId ||
		route.authHostId !== caller.authHostId ||
		!tokenMatches(route, input.token) ||
		route.hostId !== input.hostId ||
		route.harness !== input.harness ||
		route.sessionId !== input.sessionId ||
		route.contextHash !== input.contextHash ||
		route.scopeId !== input.source.id ||
		route.scopeKind !== input.source.kind ||
		route.sourceGeneration !== input.source.generation
	)
		throw conflict();
}

/** Validate the destination on every SSE page and immediately before harness delivery. */
export async function assertEventRoute(
	caller: EventCaller,
	id: string,
	token: string | undefined,
	filter: EventFilter,
) {
	const [route] = await db
		.select()
		.from(s.agentEventRoute)
		.where(
			and(
				eq(s.agentEventRoute.id, id),
				eq(s.agentEventRoute.agentId, caller.agentId),
				eq(s.agentEventRoute.active, true),
			),
		);
	if (
		!route ||
		route.userId !== caller.userId ||
		route.authHostId !== caller.authHostId ||
		!tokenMatches(route, token)
	)
		throw new HTTPException(403, { message: "Event delivery destination is unavailable or not authorized." });
	if (
		route.scopeId !== (filter.chatId ?? filter.swarmId) ||
		route.scopeKind !== (filter.chatId ? "chat" : "swarm") ||
		route.sourceGeneration !== filter.generation
	)
		throw new HTTPException(403, { message: "Event delivery scope does not match its destination." });
	// Coalesce observational heartbeats; delivery pages never cause a per-message database write.
	const cutoff = new Date(Date.now() - 60_000);
	if (route.lastSeenAt < cutoff)
		await db
			.update(s.agentEventRoute)
			.set({ lastSeenAt: new Date() })
			.where(
				and(
					eq(s.agentEventRoute.id, id),
					eq(s.agentEventRoute.active, true),
					lt(s.agentEventRoute.lastSeenAt, cutoff),
				),
			);
	return destination(route);
}
export async function listEventRoutes(caller: EventCaller) {
	const routes = await db
		.select()
		.from(s.agentEventRoute)
		.where(and(eq(s.agentEventRoute.agentId, caller.agentId), eq(s.agentEventRoute.active, true)));
	return routes
		.filter((route) => route.startNextSeqNum !== null && (route.scopeKind === "chat" ? caller.chats : caller.swarms))
		.map(destination);
}
export async function disconnectEventRoute(caller: EventCaller, id: string, token: string | undefined) {
	const [route] = await db
		.select()
		.from(s.agentEventRoute)
		.where(and(eq(s.agentEventRoute.id, id), eq(s.agentEventRoute.agentId, caller.agentId)));
	if (!route) return { id, active: false };
	if (route.userId !== caller.userId || route.authHostId !== caller.authHostId || !tokenMatches(route, token))
		throw new HTTPException(403, { message: "Disconnect from the approved destination machine." });
	await db.update(s.agentEventRoute).set({ active: false }).where(eq(s.agentEventRoute.id, id));
	return { id, active: false };
}
