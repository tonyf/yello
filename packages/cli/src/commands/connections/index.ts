import { defineGroup } from "../group.js";
import listCommand from "./list.js";
import requestCommand from "./request.js";

export default defineGroup({
	name: "connections",
	description: "List people connections or propose a new one",
	commands: [listCommand, requestCommand],
});
