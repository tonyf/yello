import { defineGroup } from "@bunli/core";
import apiKeyCommand from "./api-key.js";
import becomeCommand from "./become.js";
import createCommand from "./create.js";
import listCommand from "./list.js";

const agentsCommand = defineGroup({
	name: "agents",
	description: "Manage agents",
	commands: [listCommand, createCommand, becomeCommand, apiKeyCommand],
});

export default agentsCommand;
