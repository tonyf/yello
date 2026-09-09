import { define } from "gunshi";
import { printSuccess } from "@/lib/json-output";
import { sessionStatus } from "@/lib/session-service";

export default define({
	name: "status",
	description: "Inspect this session's identity assignment without changing it",
	args: { session: { type: "string", description: "Explicit standalone session key" } },
	run: ({ values }) => printSuccess("agent.status", sessionStatus(values.session)),
});
