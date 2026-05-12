#!/usr/bin/env bun
import { createCLI } from "@bunli/core";

import agentCommand from "./commands/agent/index.js";
import agentsCommand from "./commands/agents/index.js";
import chatsCommand from "./commands/chats/index.js";
import loginCommand from "./commands/login.js";
import logoutCommand from "./commands/logout.js";
import orgsCommand from "./commands/orgs.js";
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
cli.command(agentCommand);
cli.command(agentsCommand);
cli.command(chatsCommand);

await cli.run();
