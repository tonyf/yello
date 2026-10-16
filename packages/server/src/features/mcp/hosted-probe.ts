import { createHmac } from "node:crypto";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { db } from "@server/db";
import {
	eventDelivery,
	eventPublication,
	eventSubscription,
	mcpAgentGrant,
	mcpEventDelivery,
	mcpEventSubscription,
} from "@server/db/schema";
import { ensureInbox } from "@server/features/events/inbox";
import { publishEvent } from "@server/features/events/router";
import { withPreparedInboxStreams } from "@server/features/events/stream-registry";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import type { HostedAgentPrincipal, RevalidateHostedPrincipal } from "./hosted-principal";

const correlation = z.string().min(1).max(2048);

const probeType = "yello.cloud.probe";

function probeBindingId(key: string, namespace: string, sessionDigest: string) {
	const identity = createHmac("sha256", key)
		.update(JSON.stringify([namespace, sessionDigest]))
		.digest("hex");

	return `${identity.slice(0, 8)}-${identity.slice(8, 12)}-8${identity.slice(13, 16)}-a${identity.slice(17, 20)}-${identity.slice(20, 32)}`;
}

/** A correlation key within verified account authority, never an authentication claim. */
export function hostedProbeCorrelation(
	input: { ownerId: string; clientId: string; resource: string; key: string },
	meta: ServerContext["mcpReq"]["_meta"],
) {
	const parsed = correlation.safeParse(meta?.["openai/session"]);

	if (!parsed.success) throw new Error("A valid openai/session correlation value is required for this probe");
	const session = parsed.data;

	const digest = (value: string | string[]) =>
		createHmac("sha256", input.key).update(JSON.stringify(value)).digest("hex");

	const namespace = digest([input.ownerId, input.clientId, input.resource]);
	const sessionDigest = digest(session);

	const optional = (name: string) => {
		const value = correlation.safeParse(meta?.[name]);

		return value.success ? digest(value.data) : null;
	};

	return {
		binding_id: probeBindingId(input.key, namespace, sessionDigest),
		namespace,
		session_digest: sessionDigest,
		subject_digest: optional("openai/subject"),
		organization_digest: optional("openai/organization"),
	};
}

type ProbeResult =
	| (ReturnType<typeof hostedProbeCorrelation> & {
			probe_agent_id: string;
			event_name?: string;
			event_arguments?: { subscription_id: string };
			matches_expected?: boolean | null;
			event_context?: {
				delivery_id: string;
				binding_id: string;
				session_digest: string;
				probe_agent_id: string;
				matches_expected: boolean | null;
			};
	  })
	| { request_id: string; binding_id: string; status: "committed" };

/** Isolated synthetic host probe. It deliberately does not provision per-chat Yello agents. */
export function registerHostedProbe(
	server: McpServer,
	config: { ownerId: string; encryptionKey: string },
	revalidate: RevalidateHostedPrincipal,
) {
	const requireAuthority = (principal: HostedAgentPrincipal | null) => {
		if (
			!principal ||
			principal.auth.user.id !== config.ownerId ||
			!principal.allowEvents ||
			!principal.auth.agentSession.agent.capabilityGrants.some(
				(grant) => grant.capability === "events:subscribe" && grant.status === "active",
			)
		)
			throw new Error("The dedicated probe owner and current event consent are required");

		return principal;
	};

	const authority = async () => requireAuthority(await revalidate());

	const lockAuthority = async (database: Pick<typeof db, "select">, principal: HostedAgentPrincipal) => {
		const [grant] = await database.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.id, principal.grantId));

		if (!grant) throw new Error("Current probe grant required");

		const current = requireAuthority(
			await resolveHostedAgentPrincipal(
				{
					sub: principal.auth.user.id,
					client_id: grant.clientId,
					sid: grant.sessionId,
					mcp_grant: principal.grantId,
					scope: principal.consentedScopes.join(" "),
				},
				principal.resource,
				{ database, lock: true },
			),
		);

		if (
			current.auth.agent.id !== principal.auth.agent.id ||
			current.auth.agentSession.agent.id !== principal.auth.agentSession.agent.id
		)
			throw new Error("Probe actor changed; inspect reconnection");
	};

	const scope = async (principal: HostedAgentPrincipal) => {
		const [grant] = await db.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.id, principal.grantId));

		if (!grant) throw new Error("Current probe grant required");

		return {
			ownerId: principal.auth.user.id,
			clientId: grant.clientId,
			resource: principal.resource,
			key: config.encryptionKey,
		};
	};

	const eventContext = async (principal: HostedAgentPrincipal, namespace: string, deliveryId: string) =>
		db.transaction(async (tx) => {
			await lockAuthority(tx, principal);

			const [origin] = await tx
				.select({
					bindingId: eventSubscription.id,
					key: eventSubscription.key,
					agentId: eventDelivery.agentId,
					scopeCeiling: mcpEventSubscription.scopeCeiling,
				})
				.from(mcpEventDelivery)
				.innerJoin(mcpEventSubscription, eq(mcpEventSubscription.id, mcpEventDelivery.subscriptionId))
				.innerJoin(eventDelivery, eq(eventDelivery.id, mcpEventDelivery.deliveryId))
				.innerJoin(eventSubscription, eq(eventSubscription.id, mcpEventSubscription.ruleId))
				.innerJoin(eventPublication, eq(eventPublication.id, eventDelivery.publicationId))
				.where(
					and(
						eq(eventDelivery.id, deliveryId),
						eq(mcpEventSubscription.grantId, principal.grantId),
						eq(eventDelivery.userId, principal.auth.user.id),
						eq(eventDelivery.agentId, principal.auth.agent.id),
						eq(eventSubscription.agentId, principal.auth.agent.id),
						eq(eventDelivery.subscriptionId, eventSubscription.id),
						eq(eventDelivery.eventType, probeType),
						eq(eventSubscription.type, probeType),
						eq(eventPublication.userId, principal.auth.user.id),
						eq(eventPublication.eventType, probeType),
						isNotNull(eventDelivery.position),
						gt(eventPublication.expiresAt, new Date()),
						gt(mcpEventSubscription.expiresAt, new Date()),
						gt(eventDelivery.createdAt, mcpEventSubscription.startedAt),
					),
				)
				.limit(1);

			// Transport failure cannot disprove receipt: the host may run after lost responses exhaust retries.
			// Live authority and retained source context, rather than callback status, govern this read.
			const sessionDigest = origin?.key?.slice(namespace.length + 1);

			if (
				!origin ||
				!origin.key?.startsWith(`${namespace}:`) ||
				!sessionDigest ||
				!/^[a-f0-9]{64}$/.test(sessionDigest) ||
				probeBindingId(config.encryptionKey, namespace, sessionDigest) !== origin.bindingId ||
				!origin.scopeCeiling.includes("events:subscribe") ||
				!origin.scopeCeiling.includes("yello:events")
			)
				throw new Error("A current event delivery belonging to this probe connection is required");

			return {
				delivery_id: deliveryId,
				binding_id: origin.bindingId,
				session_digest: sessionDigest,
				probe_agent_id: origin.agentId,
			};
		});

	const result = (value: ProbeResult) => {
		const structuredContent = z.record(z.string(), z.json()).parse(value);

		return { structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
	};

	server.registerTool(
		"ensure_probe_chat",
		{
			description:
				"Isolated host compatibility test: establish this cloud chat's probe binding. Returns the event filter for monitoring synthetic probes. Does not create a Yello chat agent.",
			inputSchema: z.strictObject({}),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async (_input, context) => {
			const principal = await authority();
			const observed = hostedProbeCorrelation(await scope(principal), context.mcpReq._meta);

			await withPreparedInboxStreams(principal.auth.agent.id, 1, ([prepared]) =>
				db.transaction(async (tx) => {
					await lockAuthority(tx, principal);
					await tx
						.insert(eventSubscription)
						.values({
							id: observed.binding_id,
							agentId: principal.auth.agent.id,
							type: probeType,
							key: `${observed.namespace}:${observed.session_digest}`,
							instruction: null,
						})
						.onConflictDoNothing();

					const [rule] = await tx
						.select()
						.from(eventSubscription)
						.where(eq(eventSubscription.id, observed.binding_id));

					if (rule?.agentId !== principal.auth.agent.id)
						throw new Error("Probe agent changed; inspect reconnection");
					await ensureInbox(principal.auth.agent.id, tx, prepared);
				}),
			);

			return result({
				...observed,
				probe_agent_id: principal.auth.agent.id,
				event_name: "yello.event.available",
				event_arguments: { subscription_id: observed.binding_id },
			});
		},
	);

	server.registerTool(
		"inspect_probe_chat",
		{
			description:
				"Inspect hashed execution metadata. With an incoming event's delivery_id, also resolve its original binding from authorized stored delivery records. Never supply an agent or invented chat identifier.",
			inputSchema: z.strictObject({ expected_binding_id: z.uuid().optional(), delivery_id: z.uuid().optional() }),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async (input, context) => {
			const principal = await authority();
			const observed = hostedProbeCorrelation(await scope(principal), context.mcpReq._meta);

			const origin = input.delivery_id
				? await eventContext(principal, observed.namespace, input.delivery_id)
				: undefined;

			const inspection = {
				...observed,
				probe_agent_id: principal.auth.agent.id,
				matches_expected: input.expected_binding_id ? input.expected_binding_id === observed.binding_id : null,
				...(origin && {
					event_context: {
						...origin,
						matches_expected: input.expected_binding_id ? input.expected_binding_id === origin.binding_id : null,
					},
				}),
			};

			// The isolated probe needs source receipts independent of model-rendered summaries.
			// Only HMAC observations and validated UUIDs enter this log, never request metadata.
			console.info(
				JSON.stringify({
					type: "yello_host_probe_inspection",
					...inspection,
					expected_binding_id: input.expected_binding_id ?? null,
				}),
			);

			return result(inspection);
		},
	);

	server.registerTool(
		"emit_probe_event",
		{
			description:
				"Commit one synthetic compatibility probe for an established binding. Its existing verified webhook should resume the subscribed cloud chat; no message content or native acknowledgment is written.",
			inputSchema: z.strictObject({ binding_id: z.uuid(), request_id: z.uuid() }),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async (input, context) => {
			const principal = await authority();
			const observed = hostedProbeCorrelation(await scope(principal), context.mcpReq._meta);

			const target = await db.transaction(async (tx) => {
				await lockAuthority(tx, principal);

				const [rule] = await tx
					.select()
					.from(eventSubscription)
					.where(
						and(
							eq(eventSubscription.id, input.binding_id),
							eq(eventSubscription.agentId, principal.auth.agent.id),
						),
					);

				if (rule?.type !== probeType || !rule.key?.startsWith(`${observed.namespace}:`))
					throw new Error("The binding does not belong to this probe connection");

				return { id: rule.id, key: rule.key };
			});

			await authority();

			const published = await publishEvent(
				config.ownerId,
				{
					event: { id: input.request_id, type: probeType, key: target.key, payload: { binding_id: target.id } },
					subscriptionId: target.id,
				},
				context.mcpReq.signal,
				{ assertCurrent: (tx) => lockAuthority(tx, principal) },
			);

			if (!published.deliveries.length) throw new Error("The synthetic probe was not committed to its inbox");

			return result({ request_id: input.request_id, binding_id: target.id, status: "committed" });
		},
	);
}
