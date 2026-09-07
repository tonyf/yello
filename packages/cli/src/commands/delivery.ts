import { sameSource } from "@yellobook/server/streams";
import { define } from "gunshi";
import { terminalSafeText } from "@/lib/format";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { bindRemoteRoute, prepareRouteEnable } from "@/lib/service/remote";
import { withBindingRuntime } from "@/lib/service/runtime";
import { parseReplayPosition } from "@/lib/service/scope";
import { type DeliveryBinding, DeliveryStore } from "@/lib/service/store";

export const nameArg = {
	type: "positional",
	required: true,
	description: "Saved connection name, such as launch-review",
} as const;
export const allowArg = {
	type: "boolean",
	default: false,
	description: "Confirm the user's permission for automatic Codex turns and usage",
} as const;

export function deliveryConsent(
	config: Pick<DeliveryBinding, "taskTitle" | "agentName" | "handle" | "scopeTitle" | "harness">,
) {
	if (config.harness === "claude")
		return `Allow queued Yello events from “${terminalSafeText(config.scopeTitle)}” for ${terminalSafeText(config.handle)} in “${terminalSafeText(config.taskTitle)}”? Delivery occurs at the next hook and does not authorize external actions.`;
	return `Let Yello resume “${terminalSafeText(config.taskTitle)}”? New updates in “${terminalSafeText(config.scopeTitle)}” can resume this task as ${terminalSafeText(config.agentName)} (${terminalSafeText(config.handle)}), even while you are away. This uses your Codex allowance. Wakeup permission does not authorize sending messages or other external actions; those still follow your instructions and existing approvals.`;
}

export function output(command: string, data: unknown, pretty: boolean, message: string) {
	if (pretty) console.log(terminalSafeText(message));
	else printSuccess(command, data);
}

export const pauseCommand = (namespace: "codex" | "service" = "codex") =>
	define({
		name: "pause",
		description: "Pause future wakeups without interrupting an active Codex turn",
		args: { name: nameArg, pretty: prettyArg },
		run: ({ values }) => {
			const store = new DeliveryStore();
			try {
				const config = store.setEnabled(values.name, false);
				output(
					`${namespace}.pause`,
					{ connection: config.name, enabled: false },
					values.pretty,
					`Paused wakeups for “${config.taskTitle}”. Any active turn continues.`,
				);
			} finally {
				store.close();
			}
		},
	});

export const enableCommand = (namespace: "codex" | "service" = "codex") =>
	define({
		name: "enable",
		description: "Preview or re-enable a saved connection with the user's permission",
		args: { name: nameArg, "allow-wakeups": allowArg, pretty: prettyArg },
		run: async ({ values }) => {
			const store = new DeliveryStore();
			try {
				const { config } = store.get(values.name);
				if (!values["allow-wakeups"]) {
					output(
						`${namespace}.enable`,
						{ approvalRequired: true, message: deliveryConsent(config) },
						values.pretty,
						deliveryConsent(config),
					);
					return;
				}
				await withBindingRuntime(config, async (runtime) => {
					if (runtime.agent.id !== config.agentId || runtime.authAgentId !== config.authAgentId)
						throw new CliError("The saved Yello identity changed. Create a new connection.", "identity_mismatch");
					await prepareRouteEnable(store, config.name, runtime);
				});
				store.setEnabled(values.name, true);
				output(
					`${namespace}.enable`,
					{ connection: values.name, enabled: true },
					values.pretty,
					`Enabled “${config.taskTitle}”. Run yello service start to listen.`,
				);
			} finally {
				store.close();
			}
		},
	});

export const resolveConnectionCommand = (namespace: "codex" | "service" = "codex") =>
	define({
		name: "resolve",
		description: "Resolve a paused delivery after reviewing the Codex task",
		args: {
			name: nameArg,
			delivered: {
				type: "boolean",
				default: false,
				description: "Confirm the pending events were handled; advance their checkpoint",
			},
			retry: {
				type: "boolean",
				default: false,
				description: "Authorize retrying the pending batch; an uncertain turn might be duplicated",
			},
			from: {
				type: "string",
				description: "Explicit source replay position after reviewing possible repeated work",
			},
			"reset-cursor": {
				type: "boolean",
				default: false,
				description: "After reviewing current content, discard pending history and start from now",
			},
			pretty: prettyArg,
		},
		run: async ({ values }) => {
			if (
				[values.delivered, values.retry, values["reset-cursor"], values.from !== undefined].filter(Boolean)
					.length !== 1
			)
				throw new CliError(
					"Choose --delivered, --retry, --from, or --reset-cursor after reviewing the task.",
					"invalid_arguments",
				);
			const store = new DeliveryStore();
			let release: (() => void) | undefined;
			try {
				const { config, journal } = store.get(values.name);
				if (config.enabled)
					throw new CliError("Pause this connection before resolving its checkpoint.", "codex_pause_required");
				release = store.lease(config);
				if (values["reset-cursor"] || values.from !== undefined) {
					journal.nextSeqNum = await recoverPosition(store, config, values.from);
					journal.pending = null;
				} else {
					assertPendingBatch(journal.pending);
					if (values.delivered) {
						journal.nextSeqNum = journal.pending.nextSeqNum;
						journal.pending = null;
					} else {
						journal.pending.phase = "prepared";
						delete journal.pending.turnId;
					}
				}
				journal.lastError = undefined;
				store.saveJournal(values.name, journal);
				output(
					`${namespace}.resolve`,
					{ connection: values.name, source: config.source, nextSeqNum: journal.nextSeqNum, enabled: false },
					values.pretty,
					"Checkpoint updated. The connection remains paused.",
				);
			} finally {
				release?.();
				store.close();
			}
		},
	});

async function recoverPosition(store: DeliveryStore, config: DeliveryBinding, from?: string) {
	return withBindingRuntime(config, async (runtime) => {
		const remote = config.remote ? bindRemoteRoute(store, config, runtime) : undefined;
		const source = await runtime.api.eventSource(config.scope);
		if (!sameSource(config.source, source.source))
			throw new CliError(
				"The source generation changed. Create a new approved route.",
				"source_generation_mismatch",
			);
		const next = from === undefined ? source.tailNextSeqNum : parseReplayPosition(from);
		await runtime.api.events(config.scope, next, config.source, remote);
		return next;
	});
}

function assertPendingBatch<T>(batch: T): asserts batch is NonNullable<T> {
	if (!batch) throw new CliError("This connection has no pending batch.", "codex_no_pending_batch");
}
