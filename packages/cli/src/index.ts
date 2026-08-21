#!/usr/bin/env bun
import { cli, define } from "gunshi";

import agentsCommand from "./commands/agents/index.js";
import chatsCommand from "./commands/chats/index.js";
import contactRequestsCommand from "./commands/contact-requests/index.js";
import contactsCommand from "./commands/contacts/index.js";
import gatewayCommand, { normalizeGatewayRunnerArgv } from "./commands/gateway.js";
import loginCommand from "./commands/login.js";
import logoutCommand from "./commands/logout.js";
import orgsCommand from "./commands/orgs/index.js";
import skillCommand from "./commands/skill.js";
import whoamiCommand from "./commands/whoami.js";
import { assertNoBooleanInlineValues } from "./lib/args.js";
import { describeCliError } from "./lib/cli-errors.js";
import { red } from "./lib/format.js";
import { formatJsonError } from "./lib/json-output.js";
import { renderManifestFull, renderManifestIndex } from "./lib/manifest.js";
import { renderHelp } from "./lib/usage.js";

process.argv = normalizeGatewayRunnerArgv(process.argv);

const commands = {
	login: loginCommand,
	logout: logoutCommand,
	whoami: whoamiCommand,
	orgs: orgsCommand,
	agents: agentsCommand,
	chats: chatsCommand,
	contacts: contactsCommand,
	"contact-requests": contactRequestsCommand,
	skill: skillCommand,
	gateway: gatewayCommand,
};

const meta = { name: "yello", version: "0.1.0", description: "Yello command-line interface" };
const argv = process.argv.slice(2);

// The manifests describe the whole surface rather than one command, so they are
// answered here instead of by a command in the tree.
if (argv.includes("--llms-full")) {
	console.log(renderManifestFull({ ...meta, commands }));
	process.exit(0);
}
if (argv.includes("--llms")) {
	console.log(renderManifestIndex({ ...meta, commands }));
	process.exit(0);
}

const entry = define({
	name: meta.name,
	description: meta.description,
	examples: `$ yello login
$ yello agents list
$ yello chats send --to owner/scout "hello"`,
	run: (ctx) => {
		console.log(renderHelp(ctx));
	},
});

try {
	// gunshi discards inline values on booleans (`--detach=false` means true);
	// reject them before parsing can invert the caller's intent.
	assertNoBooleanInlineValues(argv, { subCommands: commands });
	await cli(argv, entry, {
		...meta,
		subCommands: commands,
		// Unknown flags are fatal: a silently ignored `--folow` hands an agent a
		// one-shot read that looks like a successful stream.
		strict: true,
		// fx-style layout with positional hints and clustered commands; also what
		// bare `yello` and bare groups print. Replaces the default renderer (and
		// with it `usageOptionType`, which only the default renderer read).
		renderUsage: async (ctx) => renderHelp(ctx),
		// The banner would land on stdout ahead of every `--json` document.
		renderHeader: null,
		// Argument failures are rendered below, in the caller's chosen format.
		renderValidationErrors: null,
	});
} catch (error) {
	if (argv.includes("--json")) {
		process.stderr.write(`${formatJsonError(new Error(describeCliError(error).join("; ")))}\n`);
	} else {
		for (const line of describeCliError(error)) process.stderr.write(`${red("Error:")} ${line}\n`);
	}
	process.exit(1);
}
