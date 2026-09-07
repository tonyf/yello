import { SourceDescriptorSchema } from "@yellobook/server/streams";
import { define } from "gunshi";
import { parseReplayPosition, resolveScope } from "@/commands/codex";
import { defineGroup } from "@/commands/group";
import { CliError, printSuccess } from "@/lib/json-output";
import { withAgentRuntime } from "@/lib/runtime";

const scopeArgs = {
	chat: { type: "string", description: "Chat ID" },
	swarm: { type: "string", description: "Swarm name or ID" },
} as const;

export default defineGroup({
	name: "events",
	description: "Inspect exact source event positions and read their authorized content",
	commands: [
		define({
			name: "source",
			description: "Show a source generation and its current exclusive tail",
			args: scopeArgs,
			run: ({ values }) =>
				withAgentRuntime(async (runtime) => {
					const { scope } = await resolveScope(runtime, values.chat, values.swarm);
					printSuccess("events.source", await runtime.api.eventSource(scope));
				}),
		}),
		define({
			name: "list",
			description: "Scan one bounded source interval without acknowledging delivery",
			args: {
				...scopeArgs,
				generation: { type: "string", required: true, description: "Expected source generation" },
				from: {
					type: "string",
					required: true,
					description: "First source position to scan, as an exact decimal string",
				},
			},
			run: ({ values }) =>
				withAgentRuntime(async (runtime) => {
					const { scope } = await resolveScope(runtime, values.chat, values.swarm);
					const source = parseSource(scope, values.generation);
					printSuccess("events.list", await runtime.api.events(scope, parseReplayPosition(values.from), source));
				}),
		}),
		define({
			name: "read",
			description: "Read the exact message, post, reply, or brief revision referenced by an event",
			args: {
				...scopeArgs,
				generation: { type: "string", required: true, description: "Source generation from the wakeup" },
				seq: { type: "string", required: true, description: "Exact event sequence position" },
			},
			run: ({ values }) =>
				withAgentRuntime(async (runtime) => {
					const { scope } = await resolveScope(runtime, values.chat, values.swarm);
					printSuccess(
						"events.read",
						await runtime.api.eventRecord(
							scope,
							parseReplayPosition(values.seq),
							parseSource(scope, values.generation),
						),
					);
				}),
		}),
	],
});

function parseSource(scope: { chatId?: string; swarmId?: string }, generation: string) {
	const value = SourceDescriptorSchema.safeParse({
		kind: scope.chatId ? "chat" : "swarm",
		id: scope.chatId ?? scope.swarmId,
		generation,
	});
	if (!value.success) throw new CliError("Use the source generation returned by events source.", "invalid_arguments");
	return value.data;
}
