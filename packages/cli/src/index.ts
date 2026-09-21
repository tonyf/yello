#!/usr/bin/env bun
import "./instrument";
import * as Sentry from "@sentry/bun";
import { cli, define, isArgsValidationError, isCommandNotFoundError } from "gunshi";
import agentCommand from "@/commands/agent";
import chatsCommand from "@/commands/chats";
import connectionsCommand from "@/commands/connections";
import deliveryCommand from "@/commands/delivery";
import hooksCommand from "@/commands/hooks";
import loginCommand from "@/commands/login";
import logoutCommand from "@/commands/logout";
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
import {
	CliError,
	errorDocument,
	isBrokenPipeError,
	OutputClosedError,
	prefersPrettyOutput,
	printError,
} from "@/lib/json-output";
import { closeLocalPii } from "@/lib/privacy/detect";
import { selectAgent } from "@/lib/runtime";
import { resolveSessionContext, selectStandaloneSession } from "@/lib/session-context";
import { telemetryCommand } from "@/lib/telemetry";
import { renderHelp } from "@/lib/usage";
import { CLI_VERSION } from "@/lib/version";

const commands = {
	hooks: hooksCommand,
	delivery: deliveryCommand,
	login: loginCommand,
	logout: logoutCommand,
	whoami: whoamiCommand,
	agent: agentCommand,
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

function writeCommandError(error: Error): void {
	if (argv[0] === "hooks" && ["session-start", "prompt-check", "connect"].includes(argv[1] ?? "")) {
		process.stderr.write(`${describeCliError(error).join("; ")}\n`);
	} else if (prefersPrettyOutput(argv)) {
		for (const line of describeCliError(error)) process.stderr.write(`${red("Error:")} ${line}\n`);
	} else {
		printError(error);
	}
}

function handleCommandError(error: Error): void {
	if (error instanceof OutputClosedError || isBrokenPipeError(error)) {
		process.exitCode = 0;
	} else {
		const entries = error instanceof AggregateError ? error.errors : [error];

		const validationFailure = entries.some((entry) => isArgsValidationError(entry) || isCommandNotFoundError(entry));

		const outputError = validationFailure
			? new CliError(describeCliError(error).join("; "), "invalid_arguments")
			: error;

		Sentry.getActiveSpan()?.setStatus({ code: 2, message: "command_failed" });

		if (error instanceof CliError && error.requestId) {
			Sentry.setTag("request_id", error.requestId);
			Sentry.setAttributes({ request_id: error.requestId });
		}

		if (!validationFailure)
			Sentry.logger.warn("CLI command failed", {
				error_code: errorDocument(error).error.code,
			});

		if (!validationFailure && !(error instanceof CliError)) Sentry.captureException(error);

		writeCommandError(outputError);

		process.exitCode = 1;
	}
}

await Sentry.startSpan({ name: "yello", op: "cli.command" }, async (span) => {
	try {
		const identity = extractIdentityArg(argv);
		const context = extractSessionArg(identity.argv);
		argv = normalizeUpdateVersionArg(context.argv);
		const command = telemetryCommand(argv, { subCommands: commands });
		span.updateName(command);
		Sentry.setTag("command", command);
		Sentry.setAttributes({ command });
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
		handleCommandError(error instanceof Error ? error : new Error(String(error)));
	} finally {
		await closeLocalPii();
	}
});

await Sentry.close(argv[0] === "hooks" ? 1 : 2_000);
