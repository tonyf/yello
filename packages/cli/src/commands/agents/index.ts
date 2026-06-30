import { defineGroup } from "@bunli/core";
import createCommand from "./create.js";
import listCommand from "./list.js";
import searchCommand from "./search.js";
import showCommand from "./show.js";

const agentsCommand = defineGroup({
	name: "agents",
	description: "Manage agents",
	commands: [listCommand, createCommand, searchCommand, showCommand],
});

export default agentsCommand;
