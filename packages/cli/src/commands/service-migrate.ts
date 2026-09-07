import { sameSource } from "@yellobook/server/streams";
import { define } from "gunshi";
import { parseReplayPosition, withBindingRuntime } from "@/commands/codex";
import { type WakeupBinding, WakeupStore } from "@/lib/codex/store";
import { CliError, printSuccess } from "@/lib/json-output";
import { assertRemoteDestination, ensureRemoteRoute } from "@/lib/service/remote";
import { assertSavedRoute } from "@/lib/service/sessions";

export const migrate = define({
	name: "migrate",
	description: "Archive a v1 journal and explicitly approve an source replay boundary for the same destination",
	args: {
		name: { type: "positional", required: true, description: "Legacy route name" },
		from: {
			type: "string",
			required: true,
			description: "Explicit source next position; never the old PostgreSQL cursor",
		},
		generation: { type: "string", required: true, description: "Source generation from events source" },
		"legacy-stopped": {
			type: "boolean",
			default: false,
			description: "Confirm the old worker is stopped and will stay stopped",
		},
		"replay-pending": {
			type: "boolean",
			default: false,
			description: "Allow repeated work when archiving an unresolved v1 batch",
		},
		"allow-delivery": {
			type: "boolean",
			default: false,
			description: "Approve replay to the original destination and automatic Codex usage",
		},
	},
	run: async ({ values }) => {
		const from = parseReplayPosition(values.from),
			store = new WakeupStore();
		let release: (() => void) | undefined;
		try {
			const legacy = store.legacyBindings().find((row) => row.name === values.name);
			if (!legacy)
				throw new CliError(
					"No v1 route found. Use service enable for an already migrated reservation.",
					"event_protocol_migration_required",
				);
			const config = legacy.config as unknown as WakeupBinding;
			if (!values["allow-delivery"] || !values["legacy-stopped"]) {
				printSuccess("service.migrate", {
					approvalRequired: true,
					connection: values.name,
					fromSeqNum: from,
					generation: values.generation,
					pending: Boolean(legacy.journal.pending),
					message:
						"Stop the old worker, review the source replay boundary and any pending batch, then add --legacy-stopped --allow-delivery. Replay can repeat previously handled work. The original journal will be archived intact.",
				});
				return;
			}
			release = store.lease(config);
			if (config.remote) assertRemoteDestination(config, store.hostId());
			assertSavedRoute(config);
			await withBindingRuntime(config, async (runtime) => {
				if (runtime.agent.id !== config.agentId || runtime.authAgentId !== config.authAgentId)
					throw new CliError("The original identity changed.", "identity_mismatch");
				const { source } = await runtime.api.eventSource(config.scope);
				if (!sameSource(source, { ...source, generation: values.generation }))
					throw new CliError("The source generation changed.", "source_generation_mismatch");
				await runtime.api.events(config.scope, from, source);
				store.migrateLegacy(values.name, source, from, values["replay-pending"]);
				await ensureRemoteRoute(store, values.name, runtime);
				store.setEnabled(values.name, true);
				printSuccess("service.migrate", {
					connection: values.name,
					source,
					nextSeqNum: from,
					enabled: true,
					legacyJournalArchived: true,
				});
			});
		} finally {
			release?.();
			store.close();
		}
	},
});
