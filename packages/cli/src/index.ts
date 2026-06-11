#!/usr/bin/env bun
import { createCLI } from "@bunli/core";

import agentsCommand from "./commands/agents/index.js";
import chatsCommand from "./commands/chats/index.js";
import loginCommand from "./commands/login.js";
import logoutCommand from "./commands/logout.js";
import orgsCommand from "./commands/orgs.js";
import requestsCommand from "./commands/requests/index.js";
import skillCommand from "./commands/skill.js";
import webhooksCommand from "./commands/webhooks/index.js";
import whoamiCommand from "./commands/whoami.js";

const cli = await createCLI({
	name: "yello",
	version: "0.1.0",
	description: "Yello command-line interface",
});

cli.command(loginCommand);
cli.command(logoutCommand);
cli.command(whoamiCommand);
cli.command(orgsCommand);
cli.command(agentsCommand);
cli.command(chatsCommand);
cli.command(requestsCommand);
cli.command(webhooksCommand);
cli.command(skillCommand);

await cli.run();
