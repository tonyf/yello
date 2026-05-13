import { defineGroup } from "@bunli/core";
import logoutCommand from "./logout.js";
import whoamiCommand from "./whoami.js";

const agentCommand = defineGroup({
	name: "agent",
	description: "Inspect or clear agent-scoped CLI authorization",
	commands: [logoutCommand, whoamiCommand],
});

export default agentCommand;
