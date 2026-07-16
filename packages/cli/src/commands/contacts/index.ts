import { defineGroup } from "@bunli/core";
import listCommand from "./list.js";
import removeCommand from "./remove.js";

const contactsCommand = defineGroup({
	name: "contacts",
	description: "List and remove accepted contacts",
	commands: [listCommand, removeCommand],
});

export default contactsCommand;
