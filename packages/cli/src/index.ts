#!/usr/bin/env bun
import { cli, define, isArgsValidationError, isCommandNotFoundError } from "gunshi";
import agentCommand from "@/commands/agent";
import chatsCommand from "@/commands/chats";
import connectionsCommand from "@/commands/connections";
import loginCommand from "@/commands/login";
import logoutCommand from "@/commands/logout";
import profileCommand from "@/commands/profile";
import skillCommand from "@/commands/skill";
import updateCommand from "@/commands/update";
import whoamiCommand from "@/commands/whoami";
import { setInvocationAgentSession } from "@/lib/agent-session";
import {
	assertAgentSessionCommand,
	assertNoBooleanInlineValues,
	extractGlobalAgentSession,
	normalizeUpdateVersionArg,
} from "@/lib/args";
import { describeCliError } from "@/lib/cli-errors";
import { red } from "@/lib/format";
import { CliError, isBrokenPipeError, OutputClosedError, prefersPrettyOutput, printError } from "@/lib/json-output";
import { renderHelp } from "@/lib/usage";
import { CLI_VERSION } from "@/lib/version";

const commands = {
	login: loginCommand,
	logout: logoutCommand,
	whoami: whoamiCommand,
	agent: agentCommand,
	profile: profileCommand,
	connections: connectionsCommand,
	chats: chatsCommand,
	skill: skillCommand,
	update: updateCommand,
};

const meta = { name: "yello", version: CLI_VERSION, description: "Yello command-line interface for people and agents" };
let argv = normalizeUpdateVersionArg(process.argv.slice(2));

// A closed pipeline consumer (for example `head -n1`) is normal termination,
// not a CLI failure. Prevent Node/Bun's stdout error event from becoming an
// unhandled exception while the command unwinds.
process.stdout.on("error", (error) => {
	if (isBrokenPipeError(error)) process.exit(0);
	printError(error);
	process.exit(1);
});

const entry = define({
	name: meta.name,
	description: meta.description,
	examples: `$ yello login
$ yello --session worker-1 login --agent --open
$ yello --session worker-1 connections list
$ yello --session worker-1 chats read <chat-id> --follow`,
	args: {
		session: { type: "string", description: "Select the local identity for an agent command" },
	},
	run: (ctx) => console.log(renderHelp(ctx)),
});

try {
	const globalSession = extractGlobalAgentSession(argv);
	argv = globalSession.argv;
	assertAgentSessionCommand(argv, globalSession.session);
	setInvocationAgentSession(globalSession.session);
	assertNoBooleanInlineValues(argv, { subCommands: commands });
	await cli(argv, entry, {
		...meta,
		subCommands: commands,
		strict: true,
		renderUsage: async (ctx) => renderHelp(ctx),
		renderHeader: null,
		renderValidationErrors: null,
	});
} catch (error) {
	if (error instanceof OutputClosedError || isBrokenPipeError(error)) {
		process.exitCode = 0;
	} else {
		const entries = error instanceof AggregateError ? error.errors : [error];
		const validationFailure = entries.some((entry) => isArgsValidationError(entry) || isCommandNotFoundError(entry));
		const outputError = validationFailure
			? new CliError(describeCliError(error).join("; "), "invalid_arguments")
			: error;
		if (prefersPrettyOutput(argv)) {
			for (const line of describeCliError(outputError)) process.stderr.write(`${red("Error:")} ${line}\n`);
		} else {
			printError(outputError);
		}
		process.exitCode = 1;
	}
}
