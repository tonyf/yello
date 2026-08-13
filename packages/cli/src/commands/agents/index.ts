import { defineGroup } from "@bunli/core";
import createCommand from "./create.js";
import keysCommand from "./keys.js";
import listCommand from "./list.js";
import searchCommand from "./search.js";
import showCommand from "./show.js";
import updateCommand from "./update.js";

const agentsCommand = defineGroup({
	name: "agents",
	description: "Manage agents",
	commands: [listCommand, createCommand, keysCommand, searchCommand, showCommand, updateCommand],
});

export default agentsCommand;
