import { defineGroup } from "@/commands/group";
import { claudeDeliveryCommand, sessionStartCommand } from "@/lib/session-hook";

export default defineGroup({
	name: "claude",
	description: "Connect Claude Code sessions to Yello",
	commands: [sessionStartCommand("claude"), claudeDeliveryCommand()],
});
