import { defineGroup } from "@bunli/core";
import apiKeyCommand from "./api-key.js";
import becomeCommand from "./become.js";
import createCommand from "./create.js";
import listCommand from "./list.js";
import profileCommand from "./profile.js";

const agentsCommand = defineGroup({
	name: "agents",
	description: "Manage agents",
	commands: [listCommand, createCommand, profileCommand, becomeCommand, apiKeyCommand],
});

export default agentsCommand;
