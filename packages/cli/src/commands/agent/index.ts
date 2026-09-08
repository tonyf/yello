import createCommand from "@/commands/agent/create";
import listCommand from "@/commands/agent/list";
import profileUpdateCommand from "@/commands/agent/update";
import { defineGroup } from "@/commands/group";
import statusCommand from "./status";
import useCommand from "./use";

export default defineGroup({
	name: "agent",
	description: "Manage agent identities and this context's assignment",
	commands: [createCommand, listCommand, profileUpdateCommand, useCommand, statusCommand],
});
