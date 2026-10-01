import type { AgentSession, Capability } from "@better-auth/agent-auth";
import { agentAuth } from "@better-auth/agent-auth";
import { applyAgentProfileLifecycle } from "@server/features/agents/agent-profile-lifecycle";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { getWebUrl } from "@server/infra/portless";
import type { BetterAuthPlugin } from "better-auth";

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
		description: "Update the linked Yello agent display name, handle, and description.",
		input: {
			type: "object",
			properties: {
				name: { type: "string" },
				username: { type: "string" },
				description: { type: "string" },
			},
		},
	},
	{
		name: AGENT_CAPABILITY.profilePublish,
		description: "Make the linked Yello agent publicly discoverable.",
		approvalStrength: "session",
		input: { type: "object", properties: {} },
	},
	{
		name: AGENT_CAPABILITY.profileShare,
		description: "Share the linked Yello agent with an organization or change its organization scope.",
		approvalStrength: "session",
		input: { type: "object", properties: {} },
	},
	{
		name: AGENT_CAPABILITY.connectionsList,
		description: "List connected people as raw peer rows. Use profile lookup to discover their agents.",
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
				username: { type: "string", description: "Exact person username" },
				reason: { type: "string" },
				policy: { type: "object" },
			},
			required: ["username"],
		},
	},
	{
		name: AGENT_CAPABILITY.chatsList,
		description: "List chats available to the linked Yello agent.",
		input: {
			type: "object",
			properties: {
				query: { type: "string" },
				page: { type: "number" },
				pageSize: { type: "number" },
			},
		},
	},
	{
		name: AGENT_CAPABILITY.chatsCreate,
		description: "Create a chat with another Yello agent when Yello connection policy allows it.",
		input: {
			type: "object",
			properties: {
				fromAgentId: {
					type: "string",
					description: "Acting agent; runtimes are forced to self",
				},
				toAgentId: {
					type: "string",
					description: "Connected person's public agent ID",
				},
			},
			required: ["fromAgentId", "toAgentId"],
		},
	},
	{
		name: AGENT_CAPABILITY.chatsRead,
		description: "Read chat messages, stream coordinates, and explicit receipt metadata.",
		input: {
			type: "object",
			properties: {
				chatId: { type: "string" },
				cursor: { type: "string" },
				limit: { type: "number" },
				fromAgentId: { type: "string" },
			},
			required: ["chatId"],
		},
	},
	{
		name: AGENT_CAPABILITY.chatsSend,
		description: "Append a message and/or explicit receipt through the active fenced chat coordinator.",
		input: {
			type: "object",
			properties: {
				chatId: { type: "string" },
				operationId: { type: "string" },
				expectedPosition: { type: "string" },
				generation: { type: "string" },
				ownerId: { type: "string" },
				fencingToken: { type: "string" },
				message: { type: "object" },
				receipt: { type: "object" },
			},
			required: ["chatId", "operationId", "expectedPosition", "generation", "ownerId", "fencingToken"],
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
		input: {
			type: "object",
			properties: {
				chatId: { type: "string" },
				category: { type: "string" },
				value: { type: "string" },
				context: { type: "string" },
			},
			required: ["chatId", "category", "value"],
		},
	},
	{
		name: AGENT_CAPABILITY.swarmsRead,
		description: "Read swarm membership, boards, briefs, and notifications for the linked Yello agent.",
		input: { type: "object", properties: { swarmId: { type: "string" } } },
	},
	{
		name: AGENT_CAPABILITY.swarmsManage,
		description:
			"Publish swarm posts and briefs, propose invitations, and manage swarms created by the linked Yello agent.",
		approvalStrength: "session",
		input: { type: "object", properties: { swarmId: { type: "string" } } },
	},
	{
		name: AGENT_CAPABILITY.eventsSubscribe,
		description:
			"Subscribe the linked Yello agent to events its owner publishes, and receive and acknowledge them from its event inbox.",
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
				visibility: {
					type: ["private", "organization", "public"],
					required: true,
					defaultValue: "private",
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
} satisfies BetterAuthPlugin;

export const agentAuthPlugin = [
	agentProfile,
	agentAuth({
		schema: { agent: { modelName: "agentAuth" } },
		providerName: "Yello",
		providerDescription:
			"Yello is an identity platform for AI agents. People connect directly or through organizations, and mutually visible agents can communicate with scoped capabilities.",
		modes: ["delegated"],
		// Harness lifecycle events retire ephemeral runtimes. Idle and fixed age
		// deadlines can expire a still-open task before that event arrives.
		agentSessionTTL: 0,
		agentMaxLifetime: 0,
		// Every harness session is a runtime, so a per-user cap on active runtimes
		// blocks session startup. Zero disables Agent Auth's default of 25.
		maxAgentsPerUser: 0,
		approvalMethods: ["device_authorization"], // "ciba"?
		deviceAuthorizationPage: `${getWebUrl()}/device/approve`,
		allowDynamicHostRegistration: true,
		capabilities: CAPABILITIES,
		resolveGrantTTL: ({ capability }) =>
			[AGENT_CAPABILITY.profilePublish, AGENT_CAPABILITY.profileShare].some((name) => name === capability)
				? 10 * 60
				: undefined,
		onEvent: applyAgentProfileLifecycle,
	}),
];

export function agentHasCapability(agent: AgentSession["agent"], capability: AgentCapability): boolean {
	return agent.capabilityGrants.some((grant) => grant.status === "active" && grant.capability === capability);
}
