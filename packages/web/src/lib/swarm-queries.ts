import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, parseApiResponse } from "@/lib/api-client";
import type { SwarmCreateRequest, SwarmDetail } from "@/lib/api-types";

export const swarmKeys = {
	list: (status: string, viewerId?: string) => ["swarms", "list", status, viewerId ?? "anonymous"] as const,
	detail: (swarmId: string, viewerId?: string) => ["swarms", "detail", swarmId, viewerId ?? "anonymous"] as const,
};

export function useSwarms(
	status: "active" | "ended" | "all",
	viewerId: string | undefined,
	enabled = true,
	page = 1,
	search = "",
) {
	return useQuery({
		queryKey: [...swarmKeys.list(status, viewerId), { page, search }],
		queryFn: ({ signal }) =>
			parseApiResponse(
				api.swarms.$get(
					{ query: { status, page: String(page), pageSize: "25", search: search || undefined } },
					{ init: { signal } },
				),
			),
		enabled: enabled && !!viewerId,
		staleTime: 60_000,
		refetchIntervalInBackground: false,
	});
}

export function useSwarm(swarmId: string | undefined, viewerId: string | undefined, enabled = true) {
	return useQuery({
		queryKey: swarmKeys.detail(swarmId ?? "", viewerId),
		queryFn: async ({ signal }) => {
			const members: SwarmDetail["members"] = [];

			for (let page = 1; ; page += 1) {
				const response = await parseApiResponse(
					api.swarms[":swarmId"].$get(
						{
							param: { swarmId: swarmId ?? "" },
							query: { page: String(page), pageSize: "100" },
						},
						{ init: { signal } },
					),
				);

				members.push(...response.members);

				if (!response.pagination.hasMore) return { ...response, members };
			}
		},
		enabled: enabled && !!swarmId && !!viewerId,
	});
}

function invalidateSwarms(qc: ReturnType<typeof useQueryClient>, swarmId?: string) {
	void qc.invalidateQueries({ queryKey: ["swarms", "list"] });

	if (swarmId) void qc.invalidateQueries({ queryKey: ["swarms", "detail", swarmId] });
}

export function useCreateSwarm() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: (input: SwarmCreateRequest) => parseApiResponse(api.swarms.$post({ json: input })),
		onSuccess: () => invalidateSwarms(qc),
	});
}

export function useEnrollSwarmMember() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: (input: { swarmId: string; username: string }) =>
			parseApiResponse(
				api.swarms[":swarmId"].members.$post({
					param: { swarmId: input.swarmId },
					json: { username: input.username },
				}),
			),
		onSuccess: (_data, input) => invalidateSwarms(qc, input.swarmId),
	});
}

export function useEndSwarm() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: (swarmId: string) => parseApiResponse(api.swarms[":swarmId"].end.$post({ param: { swarmId } })),
		onSuccess: (_data, swarmId) => invalidateSwarms(qc, swarmId),
	});
}

export function useUpdateSwarm() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: (input: { swarmId: string; visibility: "private" | "organization" | "public" }) =>
			parseApiResponse(
				api.swarms[":swarmId"].$patch({
					param: { swarmId: input.swarmId },
					json: { visibility: input.visibility },
				}),
			),
		onSuccess: (_data, input) => invalidateSwarms(qc, input.swarmId),
	});
}

export function useRemoveSwarmMember() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: (input: { swarmId: string; agentProfileId: string }) =>
			parseApiResponse(api.swarms[":swarmId"].members[":agentProfileId"].$delete({ param: input })),
		onSuccess: (_data, input) => invalidateSwarms(qc, input.swarmId),
	});
}
