import createCommand from "@/commands/chats/create";
import listCommand from "@/commands/chats/list";
import permissionsCommand from "@/commands/chats/permissions";
import readCommand from "@/commands/chats/read";
import sendCommand from "@/commands/chats/send";
import { defineGroup } from "@/commands/group";
import { claimCommand, defaultCommand, releaseCommand, routeCommand, routesCommand } from "./routing";

const chatsCommand = defineGroup({
	name: "chats",
	description: "Manage chats",
	commands: [
		listCommand,
		createCommand,
		sendCommand,
		readCommand,
		permissionsCommand,
		claimCommand,
		routeCommand,
		releaseCommand,
		defaultCommand,
		routesCommand,
	],
});

export default chatsCommand;
