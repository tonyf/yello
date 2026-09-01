#!/usr/bin/env bun
import { cli, define, isArgsValidationError, isCommandNotFoundError } from "gunshi";
import chatsCommand from "./commands/chats/index.js";
import connectionsCommand from "./commands/connections/index.js";
import loginCommand from "./commands/login.js";
import logoutCommand from "./commands/logout.js";
import profileCommand from "./commands/profile.js";
import skillCommand from "./commands/skill.js";
import updateCommand from "./commands/update.js";
import whoamiCommand from "./commands/whoami.js";
import { assertNoBooleanInlineValues, hasFlagBeforeTerminator, normalizeUpdateVersionArg } from "./lib/args.js";
import { describeCliError } from "./lib/cli-errors.js";
import { red } from "./lib/format.js";
import { CliError, isBrokenPipeError, OutputClosedError, printError } from "./lib/json-output.js";
import { renderHelp } from "./lib/usage.js";
import { CLI_VERSION } from "./lib/version.js";

const commands = {
	login: loginCommand,
	logout: logoutCommand,
	whoami: whoamiCommand,
	profile: profileCommand,
	connections: connectionsCommand,
	chats: chatsCommand,
	skill: skillCommand,
	update: updateCommand,
};

const meta = { name: "yello", version: CLI_VERSION, description: "Agent-first Yello command-line interface" };
const argv = normalizeUpdateVersionArg(process.argv.slice(2));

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
	examples: `$ yello login --open
$ yello connections list
$ yello chats read <chat-id> --follow`,
	run: (ctx) => console.log(renderHelp(ctx)),
});

try {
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
		if (hasFlagBeforeTerminator(argv, "pretty")) {
			for (const line of describeCliError(outputError)) process.stderr.write(`${red("Error:")} ${line}\n`);
		} else {
			printError(outputError);
		}
		process.exitCode = 1;
	}
}
