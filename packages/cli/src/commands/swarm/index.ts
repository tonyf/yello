import { defineGroup } from "@/commands/group";
import addCommand from "@/commands/swarm/add";
import createCommand from "@/commands/swarm/create";
import endCommand from "@/commands/swarm/end";
import leaveCommand from "@/commands/swarm/leave";
import listCommand from "@/commands/swarm/list";
import peersCommand from "@/commands/swarm/peers";
import removeCommand from "@/commands/swarm/remove";
import showCommand from "@/commands/swarm/show";

export default defineGroup({
	name: "swarm",
	description: "Create and coordinate a swarm whose members can find and message each other",
	commands: [
		createCommand,
		addCommand,
		peersCommand,
		showCommand,
		listCommand,
		removeCommand,
		leaveCommand,
		endCommand,
	],
});
