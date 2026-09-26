import { EventInstruction, EventKeyPattern, EventType } from "@yellobook/server/events";
import { define } from "gunshi";
import { z } from "zod";
import { defineGroup } from "@/commands/group";
import { localDeliveryRequest } from "@/lib/delivery/client";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const subscribe = define({
	name: "subscribe",
	description: "Receive events your owner publishes with this type, optionally narrowed by key or instruction",
	args: {
		type: { type: "string", required: true, description: "Event type, such as gmail" },
		key: { type: "string", description: "Exact event key, or a prefix ending in * such as gmail-*" },
		when: {
			type: "string",
			description: "Natural-language instruction each event must satisfy, evaluated by a model (paid plans)",
		},
		pretty: prettyArg,
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const input = z
				.strictObject({
					type: EventType,
					key: EventKeyPattern.nullable(),
					instruction: EventInstruction.nullable(),
				})
				.safeParse({ type: values.type, key: values.key ?? null, instruction: values.when ?? null });

			if (!input.success)
				throw new CliError(input.error.issues[0]?.message ?? "Invalid subscription.", "invalid_arguments");

			// Agents registered before event subscriptions lack the grant; ask the owner to approve it.
			const status = await runtime.auth.agentStatus(runtime.authAgentId);

			if (
				!status.agent_capability_grants.some(
					(grant) => grant.capability === "events:subscribe" && grant.status === "active",
				)
			)
				await runtime.auth.requestCapability({
					agentId: runtime.authAgentId,
					capabilities: ["events:subscribe"],
					reason: "Subscribe this Yello agent to events its owner publishes",
				});

			runtime.assertCurrent();
			const subscription = await runtime.api.subscribeEvents(input.data);

			if (!values.pretty) return printSuccess("events.subscribe", subscription, runtimeMeta(runtime));
			console.log(`Subscribed ${subscription.id} to ${subscription.type} ${subscription.key ?? "(any key)"}.`);
		}),
});

const subscriptions = define({
	name: "subscriptions",
	description: "List this agent's event subscriptions",
	args: { pretty: prettyArg },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { data } = await runtime.api.eventSubscriptions();

			if (!values.pretty) return printSuccess("events.subscriptions", { data }, runtimeMeta(runtime));

			for (const subscription of data)
				console.log(
					`${subscription.id} ${subscription.type} ${subscription.key ?? "(any key)"}${subscription.instruction ? ` when: ${subscription.instruction}` : ""}`,
				);
		}),
});

const unsubscribe = define({
	name: "unsubscribe",
	description: "Remove one of this agent's event subscriptions",
	args: { id: { type: "positional", required: true, description: "Subscription ID from events subscriptions" } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			if (!z.uuid().safeParse(values.id).success)
				throw new CliError("Subscription ID must be a UUID.", "invalid_arguments");

			printSuccess("events.unsubscribe", await runtime.api.unsubscribeEvents(values.id), runtimeMeta(runtime));
		}),
});

const claim = define({
	name: "claim",
	description: "Deliver this agent's event inbox to the current session, taking it over from any other session",
	run: () =>
		withAgentRuntime(async (runtime) =>
			printSuccess("events.claim", await localDeliveryRequest("inbox.claim", {}, runtime), runtimeMeta(runtime)),
		),
});

export default defineGroup({
	name: "events",
	description: "Subscribe this agent to events its owner publishes through the Yello SDK",
	commands: [subscribe, subscriptions, unsubscribe, claim],
});
