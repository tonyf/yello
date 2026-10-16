import { db } from "@server/db";
import { eventSubscription, mcpEventDelivery, mcpEventSubscription } from "@server/db/schema";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import {
	CloudContextError,
	requireCloudScopes,
	resolveCloudAgent,
	type CloudConnectionPrincipal,
} from "./cloud-connection";
import { cloudDeliveryContext } from "./cloud-policy";
import { lockHostedEventParents } from "./hosted-event-authority";
import {
	HostedEventArguments,
	HostedEventDefinition,
	HostedEventSubscribe,
	HostedEventUnsubscribe,
} from "./hosted-event-protocol";
import { authorizeHostedOwnerDelivery, type createHostedEvents } from "./hosted-events";

const argumentsSchema = HostedEventArguments.extend({ binding_id: z.uuid() });

export const CloudOwnerEventSubscribe = HostedEventSubscribe.extend({ arguments: argumentsSchema });

export const CloudOwnerEventUnsubscribe = HostedEventUnsubscribe.extend({ arguments: argumentsSchema });

export const CloudOwnerEventDefinition = {
	...HostedEventDefinition,
	description:
		"An owner-published event for an existing rule of the explicitly selected chat agent. Use data.context_delivery_id as event operation context and the separate native UUID data.delivery_id with read_event. Advisory events authorize no automatic writes and never acknowledge native delivery.",
	inputSchema: z.json().parse(z.toJSONSchema(argumentsSchema)),
};

/** Owner-event callbacks retain an explicit child binding and the existing native rule authority. */
export function createCloudOwnerEvents(events: ReturnType<typeof createHostedEvents>) {
	const agent = async (connection: CloudConnectionPrincipal, bindingId: string) => {
		const principal = await resolveCloudAgent(connection, bindingId);
		requireCloudScopes(principal, ["events:subscribe", "yello:events"]);

		return principal;
	};

	return {
		subscribe: async (
			connection: CloudConnectionPrincipal,
			input: z.infer<typeof CloudOwnerEventSubscribe>,
			revalidate: () => Promise<CloudConnectionPrincipal>,
			signal: AbortSignal,
		) =>
			events.subscribe(
				await agent(connection, input.arguments.binding_id),
				{ ...input, arguments: { subscription_id: input.arguments.subscription_id } },
				async () => agent(await revalidate(), input.arguments.binding_id),
				signal,
				input.arguments.binding_id,
			),
		unsubscribe: async (
			connection: CloudConnectionPrincipal,
			input: z.infer<typeof CloudOwnerEventUnsubscribe>,
			signal: AbortSignal,
		) =>
			events.unsubscribe(
				await agent(connection, input.arguments.binding_id),
				{ ...input, arguments: { subscription_id: input.arguments.subscription_id } },
				signal,
				input.arguments.binding_id,
			),
	};
}

/** Dispatch by the stored source type, never by an execution session or a permission-error fallback. */
export async function resolveCloudEventAgent(connection: CloudConnectionPrincipal, deliveryId: string) {
	const [source] = await db
		.select({ ruleId: mcpEventSubscription.ruleId })
		.from(mcpEventDelivery)
		.innerJoin(mcpEventSubscription, eq(mcpEventSubscription.id, mcpEventDelivery.subscriptionId))
		.where(and(eq(mcpEventDelivery.id, deliveryId), eq(mcpEventSubscription.grantId, connection.grantId)));

	if (!source) throw new CloudContextError("cloud_event_context_unavailable");

	return source.ruleId
		? cloudOwnerEventAgent(connection, deliveryId)
		: (await cloudDeliveryContext(connection, deliveryId)).agent;
}

async function cloudOwnerEventAgent(connection: CloudConnectionPrincipal, deliveryId: string) {
	return db.transaction(async (tx) => {
		const [snapshot] = await tx
			.select({ subscription: mcpEventSubscription, job: mcpEventDelivery })
			.from(mcpEventDelivery)
			.innerJoin(mcpEventSubscription, eq(mcpEventSubscription.id, mcpEventDelivery.subscriptionId))
			.where(
				and(
					eq(mcpEventDelivery.id, deliveryId),
					eq(mcpEventSubscription.grantId, connection.grantId),
					gt(mcpEventSubscription.expiresAt, new Date()),
				),
			);

		if (!snapshot?.subscription.bindingId || !snapshot.subscription.ruleId)
			throw new CloudContextError("cloud_event_context_unavailable");
		const { subscription } = snapshot;
		const bindingId = snapshot.subscription.bindingId;
		const ruleId = snapshot.subscription.ruleId;

		if (!(await lockHostedEventParents(tx, subscription.grantId, subscription.bindingId)))
			throw new CloudContextError("cloud_event_context_unavailable");
		await tx
			.select({ id: eventSubscription.id })
			.from(eventSubscription)
			.where(eq(eventSubscription.id, ruleId))
			.for("share");

		const [locked] = await tx
			.select()
			.from(mcpEventSubscription)
			.where(and(eq(mcpEventSubscription.id, subscription.id), gt(mcpEventSubscription.expiresAt, new Date())))
			.for("share");

		if (!locked || locked.bindingId !== subscription.bindingId)
			throw new CloudContextError("cloud_event_context_unavailable");

		const [job] = await tx
			.select()
			.from(mcpEventDelivery)
			.where(and(eq(mcpEventDelivery.id, deliveryId), eq(mcpEventDelivery.subscriptionId, locked.id)))
			.for("share");

		if (!job) throw new CloudContextError("cloud_event_context_unavailable");
		const scopes = connection.consentedScopes.filter((scope) => locked.scopeCeiling.includes(scope));

		const narrowed = {
			...connection,
			consentedScopes: scopes,
			claims: { ...connection.claims, scope: scopes.join(" ") },
		};

		const agent = await resolveCloudAgent(narrowed, bindingId, { database: tx, lock: true });
		requireCloudScopes(agent, ["events:subscribe", "yello:events"]);
		const { authority } = await authorizeHostedOwnerDelivery(tx, locked, job);

		if (!authority || authority.principal.auth.agent.id !== agent.auth.agent.id)
			throw new CloudContextError("cloud_event_context_unavailable");

		return agent;
	});
}
