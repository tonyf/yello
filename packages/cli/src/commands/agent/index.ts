import { defineGroup } from "@bunli/core";
import loginCommand from "./login.js";
import logoutCommand from "./logout.js";
import whoamiCommand from "./whoami.js";

const agentCommand = defineGroup({
	name: "agent",
	description: "Manage this CLI's Agent Auth runtime",
	commands: [loginCommand, logoutCommand, whoamiCommand],
});

export default agentCommand;
