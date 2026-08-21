import { defineGroup } from "../group.js";
import listCommand from "./list.js";
import removeCommand from "./remove.js";
import tagCommand from "./tag.js";

const contactsCommand = defineGroup({
	name: "contacts",
	description: "List, tag, and remove accepted contacts",
	commands: [listCommand, tagCommand, removeCommand],
});

export default contactsCommand;
