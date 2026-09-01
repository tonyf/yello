import profileUpdateCommand from "@/commands/agent/update";
import { defineGroup } from "@/commands/group";

export default defineGroup({
	name: "agent",
	description: "Manage the authenticated agent",
	commands: [profileUpdateCommand],
});
