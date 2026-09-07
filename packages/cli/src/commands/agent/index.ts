import createCommand from "@/commands/agent/create";
import listCommand from "@/commands/agent/list";
import statusCommand from "@/commands/agent/status";
import profileUpdateCommand from "@/commands/agent/update";
import useCommand from "@/commands/agent/use";
import { defineGroup } from "@/commands/group";

export default defineGroup({
	name: "agent",
	description: "Select, inspect, create, and update agent identities",
	commands: [useCommand, statusCommand, createCommand, listCommand, profileUpdateCommand],
});
