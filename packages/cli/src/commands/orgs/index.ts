import { defineGroup } from "../group.js";
import createCommand from "./create.js";
import inviteCommand from "./invite.js";
import listCommand from "./list.js";
import membersCommand from "./members.js";
import removeCommand from "./remove.js";
import useCommand from "./use.js";

const orgsCommand = defineGroup({
	name: "orgs",
	description: "Manage organizations",
	commands: [listCommand, createCommand, membersCommand, inviteCommand, removeCommand, useCommand],
});

export default orgsCommand;
