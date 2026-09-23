import type { AgentConnection, HostIdentity, ProviderConfig } from "@auth/agent";
import { z } from "zod";
import { DeliveryPreference } from "./delivery/subscription";
import { AgentSharing } from "./directory-sharing";
import { NativeAttachment } from "./hooks/attachment";
import type { SessionAssignment } from "./session-context";

const HumanCredential = z.object({
	accessToken: z.string(),
	tokenType: z.literal("Bearer"),
	expiresAt: z.string(),
	updatedAt: z.string(),
});

export type HumanCredential = z.infer<typeof HumanCredential>;

const Binding = z.object({
	assignmentRevision: z.string().optional(),
	agentId: z.string(),
	serverUrl: z.string(),
	handle: z.string().optional(),
	profileId: z.string().optional(),
	name: z.string().optional(),
	kind: z.enum(["persistent", "ephemeral"]).optional(),
	approvalExpiresAt: z.string().optional(),
	updatedAt: z.string(),
});

export type SessionBinding = z.infer<typeof Binding>;

export type IdentityRecord = Required<Pick<SessionBinding, "agentId" | "serverUrl" | "handle" | "updatedAt">> &
	Pick<SessionBinding, "name" | "kind" | "profileId" | "assignmentRevision">;

const Approval = z.object({
	method: z.string(),
	verification_uri: z.string().optional(),
	verification_uri_complete: z.string().optional(),
	user_code: z.string().optional(),
	expires_in: z.number(),
	interval: z.number(),
	notification_url: z.string().optional(),
});

const Identity = Binding.extend({ handle: z.string() });

const Provisioning = z.object({
	sharing: AgentSharing.optional(),
	name: z.string(),
	username: z.string(),
	phase: z.enum(["ready", "registering", "complete", "cancelled"]),
	agentId: z.string().optional(),
	approval: z.object({ info: Approval, expiresAt: z.string() }).optional(),
	identities: z.array(Identity),
});

export type ProvisioningAttempt = z.infer<typeof Provisioning>;

const Startup = z.object({
	failure: z.object({ code: z.string(), status: z.number().optional() }).optional(),
	directory: z.object({ path: z.string(), sharing: AgentSharing.nullable() }).optional(),
	sharingQuestionOffered: z.boolean().optional(),
	version: z.literal(1),
	contextKey: z.string(),
	serverUrl: z.string(),
	attemptId: z.string(),
	phase: z.enum(["reserved", "provisioned", "selected"]),
	expectedRevision: z.string().nullable(),
	identity: Identity.optional(),
	assignmentRevision: z.string().optional(),
});

export type StartupRecord = z.infer<typeof Startup>;

const Assignment = z.object({
	cleared: z.boolean().optional(),
	contextKey: z.string(),
	serverUrl: z.string(),
	identityId: z.string(),
	runtimeId: z.string(),
	handle: z.string(),
	revision: z.string(),
});

// SDK extension fields (such as JWK curve coordinates) must survive unrelated store updates.
const Jwk = z.object({ kty: z.string() }).catchall(z.json());

const Keypair = z.object({ publicKey: Jwk, privateKey: Jwk });

const Host: z.ZodType<HostIdentity> = z.object({ keypair: Keypair, createdAt: z.number() });

const Primitive = z.union([z.string(), z.number(), z.boolean()]);

const Constraints = z.record(
	z.string(),
	z.union([
		Primitive,
		z.object({
			eq: Primitive.optional(),
			min: z.number().optional(),
			max: z.number().optional(),
			in: z.array(Primitive).optional(),
			not_in: z.array(Primitive).optional(),
		}),
	]),
);

const JsonRecord = z.record(z.string(), z.json());

const Grant = z
	.object({
		capability: z.string(),
		status: z.enum(["active", "pending", "denied", "revoked"]),
		granted_by: z.string().nullable().optional(),
		constraints: Constraints.nullable().optional(),
		description: z.string().optional(),
		input: JsonRecord.optional(),
		output: JsonRecord.optional(),
		reason: z.string().optional(),
	})
	.catchall(z.json());

const Connection: z.ZodType<AgentConnection> = z.object({
	agentId: z.string(),
	hostId: z.string(),
	hostName: z.string().nullable().optional(),
	providerName: z.string(),
	issuer: z.string(),
	mode: z.enum(["delegated", "autonomous"]),
	agentKeypair: Keypair,
	capabilityGrants: z.array(Grant),
	createdAt: z.number(),
});

const Capability = z
	.object({
		name: z.string(),
		description: z.string(),
		location: z.string().optional(),
		input: JsonRecord.optional(),
		output: JsonRecord.optional(),
		approvalStrength: z.enum(["none", "session", "webauthn"]).optional(),
		grant_status: z.enum(["granted", "not_granted"]).optional(),
	})
	.catchall(z.json());

const Provider: z.ZodType<ProviderConfig> = z.object({
	version: z.string(),
	provider_name: z.string(),
	description: z.string(),
	issuer: z.string(),
	default_location: z.string().optional(),
	algorithms: z.array(z.string()),
	modes: z.array(z.enum(["delegated", "autonomous"])),
	approval_methods: z.array(z.string()),
	endpoints: z.record(z.string(), z.string()),
	capabilities: z.array(Capability).optional(),
	jwks_uri: z.string().optional(),
});

export type AgentState = {
	host: HostIdentity | null;
	connections: Record<string, AgentConnection>;
	providers: Record<string, ProviderConfig>;
	sessions: Record<string, SessionBinding>;
	assignments: Record<string, SessionAssignment>;
	registrations: Record<string, SessionBinding>;
	provisioning: Record<string, ProvisioningAttempt>;
	startups: Record<string, StartupRecord>;
	sessionDirectories?: Record<string, string>;
	deliveryPreferences: Record<string, DeliveryPreference>;
	nativeAttachments: Record<string, NativeAttachment>;
};

const Agent: z.ZodType<AgentState> = z.object({
	host: Host.nullable(),
	connections: z.record(z.string(), Connection),
	providers: z.record(z.string(), Provider),
	sessions: z.record(z.string(), Binding),
	assignments: z.record(z.string(), Assignment),
	registrations: z.record(z.string(), Binding),
	provisioning: z.record(z.string(), Provisioning),
	startups: z.record(z.string(), Startup),
	sessionDirectories: z.record(z.string(), z.string()).optional(),
	deliveryPreferences: z.record(z.string(), DeliveryPreference),
	nativeAttachments: z.record(z.string(), NativeAttachment),
});

export const YelloState = z.object({
	version: z.literal(1),
	humanCredentials: z.record(z.string(), HumanCredential),
	agent: Agent,
	updatedAt: z.string(),
});

export type YelloState = z.infer<typeof YelloState>;

export function emptyState(): YelloState {
	return {
		version: 1,
		humanCredentials: {},
		agent: {
			host: null,
			connections: {},
			providers: {},
			sessions: {},
			assignments: {},
			registrations: {},
			provisioning: {},
			startups: {},
			deliveryPreferences: {},
			nativeAttachments: {},
		},
		updatedAt: new Date(0).toISOString(),
	};
}
