import { defineGroup } from "@bunli/core";
import createCommand from "./create.js";
import { approveCommand, denyCommand } from "./decide.js";
import listCommand from "./list.js";
import permissionsCommand from "./permissions.js";
import readCommand from "./read.js";
import revokeCommand from "./revoke.js";
import sendCommand from "./send.js";

const chatsCommand = defineGroup({
	name: "chats",
	description: "Manage chats",
	commands: [
		listCommand,
		createCommand,
		sendCommand,
		readCommand,
		permissionsCommand,
		approveCommand,
		denyCommand,
		revokeCommand,
	],
});

export default chatsCommand;
