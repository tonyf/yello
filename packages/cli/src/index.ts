#!/usr/bin/env bun
import "./instrument";

import * as Sentry from "@sentry/bun";
import { cli, define, isArgsValidationError, isCommandNotFoundError } from "gunshi";
import agentCommand from "@/commands/agent";
import chatsCommand from "@/commands/chats";
import claudeCommand from "@/commands/claude";
import codexCommand from "@/commands/codex";
import connectionsCommand from "@/commands/connections";
import eventsCommand from "@/commands/events";
import loginCommand from "@/commands/login";
import logoutCommand from "@/commands/logout";
import profileCommand from "@/commands/profile";
import serviceCommand from "@/commands/service";
import skillCommand from "@/commands/skill";
import swarmCommand from "@/commands/swarm";
import updateCommand from "@/commands/update";
import whoamiCommand from "@/commands/whoami";
import { asArg, assertNoBooleanInlineValues, extractIdentityArg, normalizeUpdateVersionArg } from "@/lib/args";
import { describeCliError } from "@/lib/cli-errors";
import { red } from "@/lib/format";
import { CliError, isBrokenPipeError, OutputClosedError, prefersPrettyOutput, printError } from "@/lib/json-output";
import { selectAgent } from "@/lib/runtime";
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
	events: eventsCommand,
	codex: codexCommand,
	claude: claudeCommand,
	service: serviceCommand,
	swarm: swarmCommand,
	skill: skillCommand,
	update: updateCommand,
};

const meta = { name: "yello", version: CLI_VERSION, description: "Yello command-line interface for people and agents" };
let argv = process.argv.slice(2);

// A closed pipeline consumer (for example `head -n1`) is normal termination,
// not a CLI failure. Prevent Node/Bun's stdout error event from becoming an
// unhandled exception while the command unwinds.
process.stdout.on("error", async (error) => {
	if (isBrokenPipeError(error)) process.exit(0);
	Sentry.captureException(error);
	printError(error);
	await Sentry.close(2_000);
	process.exit(1);
});

const entry = define({
	name: meta.name,
	description: meta.description,
	examples: `$ yello login
$ yello agent create --name "Researcher"
$ yello --as tony/researcher-k7q2 connections list
$ yello --as tony/researcher-k7q2 swarm list`,
	args: { as: asArg },
	run: (ctx) => console.log(renderHelp(ctx)),
});

try {
	const identity = extractIdentityArg(argv);
	argv = normalizeUpdateVersionArg(identity.argv);
	selectAgent(identity.handle);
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
		if (!validationFailure && !(error instanceof CliError)) Sentry.captureException(error);
		if (prefersPrettyOutput(argv)) {
			for (const line of describeCliError(outputError)) process.stderr.write(`${red("Error:")} ${line}\n`);
		} else {
			printError(outputError);
		}
		process.exitCode = 1;
	}
} finally {
	await Sentry.close(2_000);
}
