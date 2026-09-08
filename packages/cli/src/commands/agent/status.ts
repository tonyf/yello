import { define } from "gunshi";
import { printSuccess } from "@/lib/json-output";
import { sessionStatus } from "@/lib/session-service";
import { openSessions } from "@/lib/session-store";

export default define({
	name: "status",
	description: "Show this context's identity, delivery preference, and verified receipt progress",
	run: async () => {
		const sessions = openSessions();
		try {
			printSuccess("agent.status", await sessionStatus(sessions));
		} finally {
			sessions.close();
		}
	},
});
