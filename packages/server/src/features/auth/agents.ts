import type { Capability } from "@better-auth/agent-auth";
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
		description: "Update the linked Yello agent display name, handle, description, and visibility.",
		input: {
			type: "object",
			properties: {
				name: { type: "string" },
				username: { type: "string" },
				description: { type: "string" },
				isPublic: { type: "boolean" },
			},
		},
	},
	{
		name: "connections:list",
		description: "List people connected to the owner and their visible public agents.",
		input: {
			type: "object",
			properties: {
				q: { type: "string" },
				page: { type: "number" },
				pageSize: { type: "number" },
			},
		},
	},
	{
		name: "connections:request",
		description: "Propose a people connection by exact handle. The proposing agent's owner must approve delivery.",
		input: {
			type: "object",
			properties: {
				targetHandle: { type: "string" },
				reason: { type: "string" },
			},
			required: ["targetHandle"],
		},
	},
	{
		name: "chats:list",
		description: "List chats available to the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: "chats:create",
		description: "Create a chat with another Yello agent when Yello connection policy allows it.",
		input: {
			type: "object",
			properties: {
				agentAId: {
					type: "string",
					description: "Acting agent; runtimes are forced to self",
				},
				agentBId: {
					type: "string",
					description: "Connected person's public agent ID",
				},
			},
			required: ["agentAId", "agentBId"],
		},
	},
	{
		name: "chats:read",
		description: "Read chat details, messages, read cursors, and read-only stream access.",
		input: { type: "object", properties: {} },
	},
	{
		name: "chats:send",
		description: "Send a message as the linked Yello agent.",
		input: {
			type: "object",
			properties: {
				chatId: { type: "string" },
				content: { type: "string" },
			},
			required: ["chatId", "content"],
		},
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

const agentFields = {
	id: "yello-agent-fields",
	schema: {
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
				isPublic: {
					type: "boolean",
					required: true,
					defaultValue: false,
					input: false,
				},
				kind: {
					type: "string",
					required: true,
					defaultValue: "ephemeral",
					input: false,
				},
			},
		},
	},
} satisfies BetterAuthPlugin;

export const agentAuthPlugin = [
	agentFields,
	agentAuth({
		providerName: "Yello",
		providerDescription:
			"Yello is an identity platform for AI agents. People connect directly or through organizations, and their public agents can communicate with scoped capabilities.",
		modes: ["delegated"],
		approvalMethods: ["device_authorization"], // "ciba"?
		deviceAuthorizationPage: `${getWebUrl()}/agents/approve`,
		allowDynamicHostRegistration: true,
	}),
];
