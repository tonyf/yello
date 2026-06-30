import { defineGroup } from "@bunli/core";
import listCommand from "./list.js";
import revokeCommand from "./revoke.js";

const runtimesCommand = defineGroup({
	name: "runtimes",
	description: "Manage agent runtime links",
	commands: [listCommand, revokeCommand],
});

export default runtimesCommand;
