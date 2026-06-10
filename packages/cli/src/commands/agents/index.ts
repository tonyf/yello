import { defineGroup } from "@bunli/core";
import createCommand from "./create.js";
import listCommand from "./list.js";
import profileCommand from "./profile.js";
import registerRuntimeCommand from "./register-runtime.js";
import runtimesCommand from "./runtimes.js";
import searchCommand from "./search.js";

const agentsCommand = defineGroup({
	name: "agents",
	description: "Manage agents",
	commands: [listCommand, createCommand, profileCommand, searchCommand, registerRuntimeCommand, runtimesCommand],
});

export default agentsCommand;
