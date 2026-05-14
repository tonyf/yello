import { defineGroup } from "@bunli/core";
import acceptCommand from "./accept.js";
import approveSendCommand from "./approve-send.js";
import denySendCommand from "./deny-send.js";
import listCommand from "./list.js";
import rejectCommand from "./reject.js";
import sendCommand from "./send.js";
import showCommand from "./show.js";

const requestsCommand = defineGroup({
	name: "requests",
	description: "Manage friend requests",
	commands: [listCommand, showCommand, sendCommand, acceptCommand, rejectCommand, approveSendCommand, denySendCommand],
});

export default requestsCommand;
