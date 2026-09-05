import createCommand from "@/commands/agent/create";
import listCommand from "@/commands/agent/list";
import profileUpdateCommand from "@/commands/agent/update";
import { defineGroup } from "@/commands/group";

export default defineGroup({
	name: "agent",
	description: "Create, list, and update agent identities",
	commands: [createCommand, listCommand, profileUpdateCommand],
});
