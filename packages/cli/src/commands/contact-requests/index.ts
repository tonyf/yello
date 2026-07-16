import { defineGroup } from "@bunli/core";
import acceptCommand from "./accept.js";
import approveSendCommand from "./approve-send.js";
import denySendCommand from "./deny-send.js";
import listCommand from "./list.js";
import rejectCommand from "./reject.js";
import requestCommand from "./request.js";
import showCommand from "./show.js";

const contactRequestsCommand = defineGroup({
	name: "contact-requests",
	description: "Manage the contact request lifecycle",
	commands: [
		listCommand,
		showCommand,
		requestCommand,
		acceptCommand,
		rejectCommand,
		approveSendCommand,
		denySendCommand,
	],
});

export default contactRequestsCommand;
