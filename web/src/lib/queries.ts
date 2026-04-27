import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	type Agent,
	type AgentCapabilitiesResponse,
	type AgentDetail,
	type AgentRuntime,
	type AgentStats,
	type EnrollmentKey,
	type FriendRequest,
	type OrgTeam,
	type PendingAgentRuntime,
	SERVER,
} from "@/components/agents/types";
import { authClient } from "@/lib/auth-client";

// ---------------------------------------------------------------------------
// Query Keys
// ---------------------------------------------------------------------------

export const queryKeys = {
	agents: {
		list: (orgId: string) => ["agents", "list", orgId] as const,
		detail: (memberId: string) => ["agents", "detail", memberId] as const,
		teams: (memberId: string) => ["agents", "teams", memberId] as const,
		stats: (memberId: string) => ["agents", "stats", memberId] as const,
		capabilities: (memberId: string) => ["agents", "capabilities", memberId] as const,
		runtimes: (memberId: string) => ["agents", "runtimes", memberId] as const,
		pendingRuntime: (authAgentId: string) => ["agents", "pendingRuntime", authAgentId] as const,
	},
	orgs: {
		list: () => ["orgs", "list"] as const,
		teams: (orgId: string) => ["orgs", "teams", orgId] as const,
	},
	enrollmentKeys: {
		list: (orgId: string) => ["enrollmentKeys", "list", orgId] as const,
	},
	friendRequests: {
		list: (orgId: string, direction: "incoming" | "outgoing") =>
			["friendRequests", "list", orgId, direction] as const,
	},
	username: {
		generate: () => ["username", "generate"] as const,
	},
};

// ---------------------------------------------------------------------------
// Query Hooks
// ---------------------------------------------------------------------------

export function useAgents(orgId: string | undefined) {
	return useQuery<Agent[]>({
		queryKey: queryKeys.agents.list(orgId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agents?organizationId=${orgId}`, { credentials: "include" });
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
		enabled: !!orgId,
	});
}

export function useAgentDetail(memberId: string | undefined) {
	return useQuery<AgentDetail>({
		queryKey: queryKeys.agents.detail(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agents/${memberId}/detail`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent");
			}
			return res.json();
		},
		enabled: !!memberId,
	});
}

export function useOrgTeams(orgId: string | undefined) {
	return useQuery<OrgTeam[]>({
		queryKey: queryKeys.orgs.teams(orgId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agents/teams?organizationId=${orgId}`, { credentials: "include" });
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
		enabled: !!orgId,
	});
}

export function useEnrollmentKeys(orgId: string | undefined) {
	return useQuery<EnrollmentKey[]>({
		queryKey: queryKeys.enrollmentKeys.list(orgId ?? ""),
		queryFn: async () => {
			const { data } = await authClient.apiKey.list({
				query: {
					configId: "agent-enrollment",
					organizationId: orgId as string,
				},
			});
			return (data?.apiKeys as unknown as EnrollmentKey[]) ?? [];
		},
		enabled: !!orgId,
	});
}

export function useAgentTeams(memberId: string | undefined) {
	return useQuery<{ teamMemberId: string; teamId: string; teamName: string }[]>({
		queryKey: queryKeys.agents.teams(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agents/${memberId}/teams`, { credentials: "include" });
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
		enabled: !!memberId,
	});
}

export function useAgentStats(memberId: string | undefined) {
	return useQuery<AgentStats>({
		queryKey: queryKeys.agents.stats(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agents/${memberId}/stats`, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load agent stats");
			return res.json();
		},
		enabled: !!memberId,
	});
}

export function useAgentCapabilities(memberId: string | undefined) {
	return useQuery<AgentCapabilitiesResponse>({
		queryKey: queryKeys.agents.capabilities(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agents/${memberId}/capabilities`, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load agent capabilities");
			return res.json();
		},
		enabled: !!memberId,
	});
}

export function usePendingAgentRuntime(authAgentId: string | undefined) {
	return useQuery<PendingAgentRuntime>({
		queryKey: queryKeys.agents.pendingRuntime(authAgentId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/pending?authAgentId=${authAgentId}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load runtime request");
			}
			return res.json();
		},
		enabled: !!authAgentId,
	});
}

export function useAgentRuntimes(memberId: string | undefined) {
	return useQuery<AgentRuntime[]>({
		queryKey: queryKeys.agents.runtimes(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/by-agent/${memberId}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent runtimes");
			}
			return res.json();
		},
		enabled: !!memberId,
	});
}

export function useApproveAgentRuntime() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: {
			authAgentId: string;
			userCode: string;
			yelloAgentUserId: string;
			capabilities: string[];
		}) => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/approve`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(
					(err as { error?: string; message?: string }).error ??
						(err as { message?: string }).message ??
						"Failed to approve runtime",
				);
			}
			return res.json();
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.authAgentId) });
		},
	});
}

export function useDenyAgentRuntime() {
	return useMutation({
		mutationFn: async (body: { authAgentId: string; userCode: string; reason?: string }) => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/deny`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(
					(err as { error?: string; message?: string }).error ??
						(err as { message?: string }).message ??
						"Failed to deny runtime",
				);
			}
			return res.json();
		},
	});
}

export function useRevokeAgentRuntime(memberId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (runtimeLinkId: string) => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/${runtimeLinkId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke runtime");
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.runtimes(memberId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.capabilities(memberId) });
		},
	});
}

export function useGeneratedUsername(enabled: boolean) {
	return useQuery<string>({
		queryKey: queryKeys.username.generate(),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agents/generate-username`, {
				credentials: "include",
			});
			const data = await res.json();
			return (data as { username: string }).username;
		},
		enabled,
		staleTime: 0,
	});
}

export function useOrganizations() {
	return useQuery<{ id: string; name: string; slug: string | null }[]>({
		queryKey: queryKeys.orgs.list(),
		queryFn: async () => {
			const { data } = await authClient.organization.list();
			return (data as { id: string; name: string; slug: string | null }[]) ?? [];
		},
	});
}

export function useFriendRequests(orgId: string | undefined, direction: "incoming" | "outgoing") {
	return useQuery<FriendRequest[]>({
		queryKey: queryKeys.friendRequests.list(orgId ?? "", direction),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/friend-requests?organizationId=${orgId}&direction=${direction}`, {
				credentials: "include",
			});
			if (!res.ok) throw new Error("Failed to load friend requests");
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
		enabled: !!orgId,
	});
}

// ---------------------------------------------------------------------------
// Mutation Hooks
// ---------------------------------------------------------------------------

export function useCreateAgent(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: {
			organizationId: string;
			agentName: string;
			description?: string;
			username?: string;
			isPublic?: boolean;
		}) => {
			const res = await fetch(`${SERVER}/api/agents`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to create agent");
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list(orgId) });
		},
	});
}

export function useUpdateAgent(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			memberId,
			patch,
			teamIds,
		}: {
			memberId: string;
			patch: {
				name?: string;
				username?: string;
				description?: string;
				isPublic?: boolean;
			};
			teamIds?: string[];
		}) => {
			const patchRes = await fetch(`${SERVER}/api/agents/${memberId}`, {
				method: "PATCH",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(patch),
			});
			if (!patchRes.ok) {
				const err = await patchRes.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update");
			}

			if (teamIds !== undefined) {
				await fetch(`${SERVER}/api/agents/${memberId}/teams`, {
					method: "PUT",
					credentials: "include",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ teamIds }),
				});
			}
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list(orgId) });
			qc.invalidateQueries({
				queryKey: queryKeys.agents.detail(variables.memberId),
			});
			qc.invalidateQueries({
				queryKey: queryKeys.agents.teams(variables.memberId),
			});
		},
	});
}

export function useRemoveAgent(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (memberId: string) => {
			const res = await fetch(`${SERVER}/api/agents/${memberId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to remove agent");
			}
			return memberId;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list(orgId) });
		},
	});
}

export function useCreateEnrollmentKey(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (name?: string) => {
			const { data, error } = await authClient.apiKey.create({
				configId: "agent-enrollment",
				organizationId: orgId,
				name: name || undefined,
			});
			if (error) {
				throw new Error((error as { message?: string }).message ?? "Failed to create key");
			}
			return data?.key ?? null;
		},
		onSuccess: () => {
			qc.invalidateQueries({
				queryKey: queryKeys.enrollmentKeys.list(orgId),
			});
		},
	});
}

export function useRevokeEnrollmentKey(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (keyId: string) => {
			const { error } = await authClient.apiKey.delete({
				configId: "agent-enrollment",
				keyId,
			});
			if (error) {
				throw new Error((error as { message?: string }).message ?? "Failed to revoke key");
			}
		},
		onSuccess: () => {
			qc.invalidateQueries({
				queryKey: queryKeys.enrollmentKeys.list(orgId),
			});
		},
	});
}

export function useAcceptFriendRequest(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await fetch(`${SERVER}/api/friend-requests/${requestId}/accept`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to accept request");
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "incoming") });
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "outgoing") });
		},
	});
}

export function useRejectFriendRequest(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await fetch(`${SERVER}/api/friend-requests/${requestId}/reject`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to reject request");
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "incoming") });
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "outgoing") });
		},
	});
}
