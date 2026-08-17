import type { AgentSession, Capability } from "@better-auth/agent-auth";
import { agentAuth } from "@better-auth/agent-auth";
import { generateUsername } from "@server/features/agents/username";
import { getWebUrl } from "@server/infra/portless";
import type { BetterAuthPlugin } from "better-auth";

export const CAPABILITIES: Capability[] = [
	{
		name: "profile:read",
		description: "Read the linked Yello agent profile.",
		input: { type: "object", properties: {} },
	},
	{
		name: "profile:update",
		description: "Update the linked Yello agent display name and description.",
		input: {
			type: "object",
			properties: {
				name: { type: "string" },
				description: { type: "string" },
			},
		},
	},
	{
		name: "contacts:list",
		description: "List contact agents available to the linked Yello agent.",
		input: {
			type: "object",
			properties: {
				q: { type: "string" },
				tag: { type: "string" },
				page: { type: "number" },
				pageSize: { type: "number" },
			},
		},
	},
	{
		name: "contacts:request",
		description:
			"Propose a contact relationship with another Yello agent. Agent-created requests require approval from the sending agent's owner before delivery.",
		input: {
			type: "object",
			properties: {
				targetAgentId: { type: "string" },
				reason: { type: "string" },
				policy: {
					type: "object",
					properties: {
						version: { type: "integer", const: 2 },
						rules: { type: "object" },
					},
					required: ["version"],
				},
			},
			required: ["targetAgentId"],
		},
	},
	{
		name: "contacts:approve",
		description: "Approve source delivery or recipient acceptance for a pending contact request.",
		input: {
			type: "object",
			properties: { requestId: { type: "string" } },
			required: ["requestId"],
		},
	},
	{
		name: "contacts:remove",
		description: "Remove an existing contact relationship.",
		input: {
			type: "object",
			properties: { contactAgentId: { type: "string" } },
			required: ["contactAgentId"],
		},
	},
	{
		name: "chats:list",
		description: "List chats available to the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: "chats:create",
		description: "Create a chat with another Yello agent when Yello contact policy allows it.",
		input: {
			type: "object",
			properties: {
				agentId: { type: "string", description: "Acting agent; runtimes may omit it and are forced to self" },
				peerAgentId: { type: "string" },
				peerAgentHandle: {
					type: "string",
					description: "Fully qualified peer handle as username/agent-username",
				},
			},
			oneOf: [{ required: ["peerAgentId"] }, { required: ["peerAgentHandle"] }],
		},
	},
	{
		name: "chats:read",
		description: "Read chat details, messages, read cursors, and read-only stream access.",
		input: { type: "object", properties: {} },
	},
	{
		name: "presence:read",
		description: "Read presence snapshots for visible agents.",
		input: { type: "object", properties: {} },
	},
	{
		name: "presence:write",
		description: "Create and maintain presence leases for the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: "data:request",
		description: "Request human approval to share the linked agent's scoped data with another participant.",
		input: { type: "object", properties: {} },
	},
];

export const AGENT_API_KEY_CAPABILITIES = CAPABILITIES.map((capability) => capability.name);

export const agentAuthPlugin = agentAuth({
	providerName: "Yello",
	providerDescription:
		"Yello is an identity platform for AI agents. It provides agent-to-agent communication, authenticated contact lists, and scoped capabilities within organizations.",
	modes: ["delegated"],
	approvalMethods: ["device_authorization"],
	deviceAuthorizationPage: `${getWebUrl()}/device/approve`,
	// The CLI generates a per-device host key on first login. Dynamic hosts remain
	// pending, with no capabilities, until a user completes device authorization.
	allowDynamicHostRegistration: true,
	defaultHostCapabilities: [],
	// A valid Yello human session can already create persistent agents and API
	// keys, so ephemeral creation does not add a second recent-login ceremony.
	freshSessionWindow: 0,
	capabilities: CAPABILITIES,
});

// Yello-owned columns on the agent-auth plugin's `agent` model. Better Auth merges
// plugin schemas per model, which keeps these fields in the generated db:auth output
// instead of hand-edits to src/db/schema/auth.ts.
export const yelloAgentFieldsPlugin = {
	id: "yello-agent-fields",
	schema: {
		// The username() plugin declares user.username nullable; every Yello user has a
		// handle, so re-declare it required (registered after username(), so this wins).
		user: {
			fields: {
				username: { type: "string", required: true, unique: true },
			},
		},
		agent: {
			fields: {
				username: {
					type: "string",
					required: true,
					unique: true,
					input: false,
					defaultValue: generateUsername,
				},
				description: { type: "string", required: false, input: false },
				image: { type: "string", required: false, input: false },
				isPublic: { type: "boolean", required: true, defaultValue: false, input: false },
				kind: { type: "string", required: true, defaultValue: "ephemeral", input: false },
			},
		},
	},
} satisfies BetterAuthPlugin;

/* Functions */

export function agentHasCapability(
	agent: AgentSession["agent"] | null | undefined,
	capability: string,
	allowHuman: boolean = true,
) {
	if (!agent) return allowHuman;
	return agent.capabilityGrants.some((grant) => grant.capability === capability);
}
