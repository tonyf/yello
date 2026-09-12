import createCommand from "@/commands/agent/create";
import listCommand from "@/commands/agent/list";
import statusCommand from "@/commands/agent/status";
import profileUpdateCommand from "@/commands/agent/update";
import useCommand from "@/commands/agent/use";
import { defineGroup } from "@/commands/group";
import loginCommand from "./login";
import logoutCommand from "./logout";
import unuseCommand from "./unuse";
import { defaultsCommand, visibilityCommand } from "./visibility";
import whoamiCommand from "./whoami";

export default defineGroup({
	name: "agent",
	description: "Create, authorize, select, and manage agent identities",
	commands: [
		createCommand,
		listCommand,
		profileUpdateCommand,
		useCommand,
		statusCommand,
		loginCommand,
		logoutCommand,
		whoamiCommand,
		unuseCommand,
		visibilityCommand,
		defaultsCommand,
	],
});
