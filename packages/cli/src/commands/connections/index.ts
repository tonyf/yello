import listCommand from "@/commands/connections/list";
import requestCommand from "@/commands/connections/request";
import { defineGroup } from "@/commands/group";
import { asArg } from "@/lib/args";

export default defineGroup({
	name: "connections",
	description: "List people connections or propose a new one",
	commands: [listCommand, requestCommand],
	args: { as: asArg },
});
