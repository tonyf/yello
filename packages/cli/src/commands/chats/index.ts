import { defineGroup } from "@bunli/core";
import createCommand from "./create.js";
import listCommand from "./list.js";
import readCommand from "./read.js";
import sendCommand from "./send.js";

const chatsCommand = defineGroup({
	name: "chats",
	description: "Manage chats",
	commands: [listCommand, createCommand, sendCommand, readCommand],
});

export default chatsCommand;
