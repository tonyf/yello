#!/usr/bin/env bun
import "./instrument";
import * as Sentry from "@sentry/bun";
import { cli, define, isArgsValidationError, isCommandNotFoundError } from "gunshi";
import agentCommand from "@/commands/agent";
import chatsCommand from "@/commands/chats";
import connectionsCommand from "@/commands/connections";
import deliveryCommand from "@/commands/delivery";
import eventsCommand from "@/commands/events";
import hooksCommand from "@/commands/hooks";
import keysCommand from "@/commands/keys";
import loginCommand from "@/commands/login";
import logoutCommand from "@/commands/logout";
import mcpCommand from "@/commands/mcp";
import mcpHttpCommand from "@/commands/mcp-http";
import notificationsCommand from "@/commands/notifications";
import onboardCommand from "@/commands/onboard";
import privacyCommand from "@/commands/privacy";
import profileCommand from "@/commands/profile";
import skillCommand from "@/commands/skill";
import swarmCommand from "@/commands/swarm";
import updateCommand from "@/commands/update";
import whoamiCommand from "@/commands/whoami";
import {
	asArg,
	assertNoBooleanInlineValues,
	extractIdentityArg,
	extractSessionArg,
	normalizeUpdateVersionArg,
	sessionArg,
	validateIdentityCommand,
} from "@/lib/args";
import { describeCliError } from "@/lib/cli-errors";
import { red } from "@/lib/format";
import { CliError, isBrokenPipeError, OutputClosedError, prefersPrettyOutput, printError } from "@/lib/json-output";
import { closeLocalPii } from "@/lib/privacy/detect";
import { selectAgent } from "@/lib/runtime";
import { resolveSessionContext, selectStandaloneSession } from "@/lib/session-context";
import { renderHelp } from "@/lib/usage";
import { CLI_VERSION } from "@/lib/version";

const commands = {
	mcp: mcpCommand,
	"mcp-http": mcpHttpCommand,
	hooks: hooksCommand,
	delivery: deliveryCommand,
	login: loginCommand,
	logout: logoutCommand,
	whoami: whoamiCommand,
	agent: agentCommand,
	events: eventsCommand,
	keys: keysCommand,
	profile: profileCommand,
	privacy: privacyCommand,
	notifications: notificationsCommand,
	connections: connectionsCommand,
	chats: chatsCommand,
	swarm: swarmCommand,
	onboard: onboardCommand,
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
	args: { as: asArg, session: sessionArg },
	run: (ctx) => console.log(renderHelp(ctx)),
});

try {
	const identity = extractIdentityArg(argv);
	const context = extractSessionArg(identity.argv);
	argv = normalizeUpdateVersionArg(context.argv);
	validateIdentityCommand(argv, identity.handle, context.session);

	if (context.session !== undefined) resolveSessionContext(context.session);
	selectStandaloneSession(context.session);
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

		if (
			argv[0] === "mcp" ||
			(argv[0] === "hooks" && ["session-start", "prompt-check", "connect"].includes(argv[1] ?? ""))
		) {
			process.stderr.write(`${describeCliError(outputError).join("; ")}\n`);
		} else if (prefersPrettyOutput(argv)) {
			for (const line of describeCliError(outputError)) process.stderr.write(`${red("Error:")} ${line}\n`);
		} else {
			printError(outputError);
		}

		process.exitCode = 1;
	}
} finally {
	await closeLocalPii();
	await Sentry.close(argv[0] === "hooks" ? 1 : 2_000);
}
