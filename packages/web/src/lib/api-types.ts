import type { PiiCategory } from "@yellobook/privacy/policy";
import type { InferRequestType, InferResponseType } from "hono/client";
import type { api } from "./api-client";

type RpcClient = typeof api;

export type OrganizationCreationAccess = InferResponseType<RpcClient["billing"]["organization-creation"]["$get"], 200>;

export type BillingStatusResponse = InferResponseType<RpcClient["billing"]["status"]["$get"], 200>;

export type AgentLifecycle = InferResponseType<RpcClient["agents"]["$post"], 201>;

export type UpdateAgentRequest = InferRequestType<RpcClient["agents"][":agentId"]["$patch"]>["json"];

export type DeleteAgentResponse = InferResponseType<RpcClient["agents"][":agentId"]["$delete"], 200>;

export type OwnedAgentsResponse = InferResponseType<RpcClient["agents"]["$get"], 200>;

export type UserProfileResponse = InferResponseType<RpcClient["profiles"][":handle"]["$get"], 200>;

export type AgentProfileResponse = InferResponseType<RpcClient["profiles"][":handle"][":username"]["$get"], 200>;

export type PublicAgentProfile = UserProfileResponse["agents"][number];

export type OwnerScopeAgent = OwnedAgentsResponse["agents"][number];

export type ChatListPage = InferResponseType<RpcClient["chats"]["$get"], 200>;

export type Chat = ChatListPage["data"][number];

export type CreateChatRequest = InferRequestType<RpcClient["chats"]["$post"]>["json"];

export type ConnectionListPage = InferResponseType<RpcClient["connections"]["$get"], 200>;

export type Connection = ConnectionListPage["data"][number];

export type ConnectionAgent = PublicAgentProfile;

export type ConnectionRequestListPage = InferResponseType<RpcClient["connections"]["requests"]["$get"], 200>;

export type ConnectionRequest = ConnectionRequestListPage["data"][number];

export type ConnectionRequestAgent = NonNullable<ConnectionRequest["proposedByAgent"]>;

export type CreateConnectionRequest = InferRequestType<RpcClient["connections"]["requests"]["$post"]>["json"];

export type ConnectionPolicy = NonNullable<CreateConnectionRequest["policy"]>;

export type PresenceSnapshotResponse = InferResponseType<RpcClient["presence"]["snapshots"]["$get"], 200>;

export type PresenceSnapshot = PresenceSnapshotResponse["snapshots"][number];

export type ChatPolicyModes = InferResponseType<RpcClient["chats"][":chatId"]["policies"][":agentId"]["$get"], 200>;

export type ChatPermissionRequestList = InferResponseType<
	RpcClient["chats"][":chatId"]["permission-requests"]["$get"],
	200
>;

type RpcChatPermissionRequest = ChatPermissionRequestList["data"][number];

/** The server validates this field with the shared category enum, which Hono currently widens to string. */
export type ChatPermissionRequest = Omit<RpcChatPermissionRequest, "category"> & { category: PiiCategory };

export type ChatShareGrantList = InferResponseType<RpcClient["chats"][":chatId"]["grants"]["$get"], 200>;

type RpcChatShareGrant = ChatShareGrantList["data"][number];

/** The server validates this field with the shared category enum, which Hono currently widens to string. */
export type ChatShareGrant = Omit<RpcChatShareGrant, "category"> & { category: PiiCategory };

export type SwarmListResponse = InferResponseType<RpcClient["swarms"]["$get"], 200>;

export type SwarmSummary = SwarmListResponse["data"][number];

export type SwarmDetail = InferResponseType<RpcClient["swarms"][":swarmId"]["$get"], 200>;

export type SwarmMember = SwarmDetail["members"][number];

export type SwarmCreateRequest = InferRequestType<RpcClient["swarms"]["$post"]>["json"];
