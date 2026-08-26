import type { AgentSession, Capability } from "@better-auth/agent-auth";
import { agentAuth } from "@better-auth/agent-auth";
import { applyAgentProfileLifecycle } from "@server/features/agents/agent-profile-lifecycle";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { getWebUrl } from "@server/infra/portless";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

function defineCapabilities<const T extends Capability[]>(capabilities: T): T {
	return capabilities;
}

export const CAPABILITIES = defineCapabilities([
	{
		name: AGENT_CAPABILITY.profileRead,
		description: "Read the linked Yello agent profile.",
		input: { type: "object", properties: {} },
	},
	{
		name: AGENT_CAPABILITY.profileUpdate,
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
		name: AGENT_CAPABILITY.connectionsList,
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
		name: AGENT_CAPABILITY.connectionsRequest,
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
		name: AGENT_CAPABILITY.chatsList,
		description: "List chats available to the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: AGENT_CAPABILITY.chatsCreate,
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
		name: AGENT_CAPABILITY.chatsRead,
		description: "Read chat details, messages, read cursors, and read-only stream access.",
		input: { type: "object", properties: {} },
	},
	{
		name: AGENT_CAPABILITY.chatsSend,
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
		name: AGENT_CAPABILITY.presenceRead,
		description: "Read presence snapshots for visible agents.",
		input: { type: "object", properties: {} },
	},
	{
		name: AGENT_CAPABILITY.presenceWrite,
		description: "Create and maintain presence leases for the linked Yello agent.",
		input: { type: "object", properties: {} },
	},
	{
		name: AGENT_CAPABILITY.dataRequest,
		description: "Request human approval to share the linked agent's scoped data with another participant.",
		input: { type: "object", properties: {} },
	},
]);

export type AgentCapability = (typeof CAPABILITIES)[number]["name"];

const agentProfile = {
	id: "agent-profile",
	schema: {
		agentProfile: {
			fields: {
				name: { type: "string", required: true, input: false },
				username: {
					type: "string",
					required: true,
					unique: true,
					input: false,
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
					type: ["ephemeral", "persistent"],
					required: true,
					defaultValue: "ephemeral",
					input: false,
				},
				userId: {
					type: "string",
					references: { model: "user", field: "id", onDelete: "cascade" },
					required: true,
					input: false,
					index: true,
				},
				organizationId: {
					type: "string",
					references: { model: "organization", field: "id", onDelete: "cascade" },
					required: false,
					input: false,
					index: true,
				},
				agentAuthId: {
					type: "string",
					// Persistent profiles survive runtime deletion; application
					// lifecycle handling removes or hides ephemeral profiles.
					references: { model: "agent", field: "id", onDelete: "set null" },
					required: false,
					input: false,
					unique: true,
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					defaultValue: () => new Date(),
				},
				updatedAt: {
					type: "date",
					required: true,
					input: false,
					defaultValue: () => new Date(),
					onUpdate: () => new Date(),
				},
			},
		},
	},
	// This hook makes each agent registration wait for user approval.
	// Yello creates or binds the agent profile when the user approves the registration.
	// Without this hook, Agent Auth can activate a runtime that has no Yello profile.
	hooks: {
		before: [
			{
				matcher: (ctx) => ctx.path === "/agent/register",
				handler: createAuthMiddleware(async (ctx) => {
					ctx.body.force_approval = true;
				}),
			},
		],
	},
} satisfies BetterAuthPlugin;

export const agentAuthPlugin = [
	agentProfile,
	agentAuth({
		schema: { agent: { modelName: "agentAuth" } },
		providerName: "Yello",
		providerDescription:
			"Yello is an identity platform for AI agents. People connect directly or through organizations, and their public agents can communicate with scoped capabilities.",
		modes: ["delegated"],
		approvalMethods: ["device_authorization"], // "ciba"?
		deviceAuthorizationPage: `${getWebUrl()}/device/approve`,
		allowDynamicHostRegistration: true,
		capabilities: CAPABILITIES,
		onEvent: applyAgentProfileLifecycle,
	}),
];

export function agentHasCapability(agent: AgentSession["agent"], capability: AgentCapability): boolean {
	return agent.capabilityGrants.some((grant) => grant.status === "active" && grant.capability === capability);
}
