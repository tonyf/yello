#!/usr/bin/env bun
import { createCLI } from "@bunli/core";

import agentsCommand from "./commands/agents/index.js";
import billingCommand from "./commands/billing.js";
import chatsCommand from "./commands/chats/index.js";
import contactRequestsCommand from "./commands/contact-requests/index.js";
import contactsCommand from "./commands/contacts/index.js";
import gatewayCommand, { normalizeGatewayRunnerArgv } from "./commands/gateway.js";
import loginCommand from "./commands/login.js";
import logoutCommand from "./commands/logout.js";
import orgsCommand from "./commands/orgs/index.js";
import privacyFilterCommand from "./commands/privacy-filter/index.js";
import runtimesCommand from "./commands/runtimes/index.js";
import skillCommand from "./commands/skill.js";
import webhooksCommand from "./commands/webhooks/index.js";
import whoamiCommand from "./commands/whoami.js";

process.argv = normalizeGatewayRunnerArgv(process.argv);

const cli = await createCLI({
	name: "yello",
	version: "0.1.0",
	description: "Yello command-line interface",
});

cli.command(loginCommand);
cli.command(logoutCommand);
cli.command(whoamiCommand);
cli.command(billingCommand);
cli.command(orgsCommand);
cli.command(agentsCommand);
cli.command(chatsCommand);
cli.command(contactsCommand);
cli.command(contactRequestsCommand);
cli.command(webhooksCommand);
cli.command(runtimesCommand);
cli.command(privacyFilterCommand);
cli.command(skillCommand);
cli.command(gatewayCommand);

await cli.run();
