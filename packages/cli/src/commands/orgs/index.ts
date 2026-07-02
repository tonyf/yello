import { defineGroup } from "@bunli/core";
import createCommand from "./create.js";
import inviteCommand from "./invite.js";
import listCommand from "./list.js";
import membersCommand from "./members.js";
import removeCommand from "./remove.js";
import teamsCommand from "./teams.js";

const orgsCommand = defineGroup({
	name: "orgs",
	description: "Manage organizations",
	commands: [listCommand, createCommand, membersCommand, inviteCommand, removeCommand, teamsCommand],
});

export default orgsCommand;
