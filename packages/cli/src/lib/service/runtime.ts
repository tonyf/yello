import { selectAgent, selectedAgentHandle } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { type AgentRuntime, withAgentRuntime } from "@/lib/runtime";
import type { DeliveryBinding } from "./store";

export async function withBindingRuntime<T>(
	config: Pick<DeliveryBinding, "handle" | "serverUrl">,
	operation: (runtime: AgentRuntime) => Promise<T>,
) {
	const selected = selectedAgentHandle();
	if (selected && selected.handle !== config.handle)
		throw new CliError("The selected identity differs from this saved connection.", "identity_mismatch");
	const server = process.env.YELLO_SERVER_URL;
	process.env.YELLO_SERVER_URL = config.serverUrl;
	selectAgent(config.handle);
	try {
		return await withAgentRuntime(operation);
	} finally {
		selectAgent(selected?.handle);
		if (server === undefined) delete process.env.YELLO_SERVER_URL;
		else process.env.YELLO_SERVER_URL = server;
	}
}
