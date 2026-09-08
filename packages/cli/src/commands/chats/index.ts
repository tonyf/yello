import createCommand from "@/commands/chats/create";
import listCommand from "@/commands/chats/list";
import permissionsCommand from "@/commands/chats/permissions";
import readCommand from "@/commands/chats/read";
import { claimCommand, releaseCommand, routeCommand, routesCommand } from "@/commands/chats/routing";
import sendCommand from "@/commands/chats/send";
import { defineGroup } from "@/commands/group";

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
		routesCommand,
	],
});

export default chatsCommand;
