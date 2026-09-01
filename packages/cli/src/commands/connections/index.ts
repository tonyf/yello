import { defineGroup } from "@/commands/group";
import listCommand from "@/commands/connections/list";
import requestCommand from "@/commands/connections/request";

export default defineGroup({
	name: "connections",
	description: "List people connections or propose a new one",
	commands: [listCommand, requestCommand],
});
