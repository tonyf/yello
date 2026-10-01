import { z } from "zod";
import { AGENT_CAPABILITY_NAMES } from "./capabilities";
import { toolNames, type ToolName } from "./mcp-tools";

export const HOSTED_MCP_SCOPES = [...AGENT_CAPABILITY_NAMES, "yello:events"] as const;

const nativeOnly = [
	"read_batch",
	"acknowledge_batch",
	"claim_event_inbox",
	"configure_delivery",
	"save_sharing_default",
	"recover_delivery",
	"setup_privacy",
	"create_monitor_ticket",
] as const;

const nativeOnlySet = new Set<ToolName>(nativeOnly);

export type HostedToolName = Exclude<ToolName, (typeof nativeOnly)[number]>;

export function isHostedTool(name: ToolName): name is HostedToolName {
	return !nativeOnlySet.has(name);
}

export const hostedToolNames = toolNames.filter(isHostedTool);

/** The API establishes these identities; model-controlled metadata cannot replace them. */
export const HostedMcpContext = z.strictObject({
	grantId: z.uuid(),
	resource: z.url(),
	agentId: z.uuid(),
	runtimeId: z.uuid(),
	scopes: z.array(z.enum(HOSTED_MCP_SCOPES)),
});

export type HostedMcpContext = z.infer<typeof HostedMcpContext>;

export const HOSTED_MCP_BINDING_HEADER = "x-yello-mcp-binding";

export const HOSTED_MCP_CAPABILITIES_HEADER = "x-yello-mcp-capabilities";

export const HostedMcpBinding = HostedMcpContext.pick({ grantId: true, agentId: true, runtimeId: true });

export function hostedMcpBinding(context: HostedMcpContext) {
	return { grantId: context.grantId, agentId: context.agentId, runtimeId: context.runtimeId };
}
