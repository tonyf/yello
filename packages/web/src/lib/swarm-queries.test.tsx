import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import {
	swarmKeys,
	useCreateSwarm,
	useEndSwarm,
	useEnrollSwarmMember,
	useRemoveSwarmMember,
	useSwarm,
	useSwarms,
	useUpdateSwarm,
} from "./swarm-queries";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
afterEach(() => fetchMock.mockReset());
function setup() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return {
		client,
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	};
}
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
test("fetches every list page and isolates viewers", async () => {
	fetchMock
		.mockResolvedValueOnce(json({ data: [{ swarm: { id: "first" } }], pagination: { hasMore: true } }))
		.mockResolvedValueOnce(json({ data: [{ swarm: { id: "second" } }], pagination: { hasMore: false } }))
		.mockResolvedValueOnce(json({ data: [], pagination: { hasMore: false } }));
	const { wrapper, client } = setup();
	const { result, rerender } = renderHook(({ viewer }) => useSwarms("all", viewer), {
		wrapper,
		initialProps: { viewer: "one" },
	});
	await waitFor(() => expect(result.current.data).toHaveLength(2));
	expect(fetchMock.mock.calls[1]?.[0]).toContain("page=2");
	expect(fetchMock.mock.calls[0]?.[0]).toContain("status=all");
	rerender({ viewer: "two" });
	expect(result.current.data).toBeUndefined();
	await waitFor(() => expect(result.current.data).toEqual([]));
	expect(client.getQueryData(swarmKeys.list("all", "one"))).toHaveLength(2);
});
test("collects every member page and preserves server management permissions", async () => {
	fetchMock
		.mockResolvedValueOnce(
			json({
				swarm: { id: "swarm" },
				members: [{ agentProfileId: "one" }],
				canManage: true,
				pagination: { hasMore: true },
			}),
		)
		.mockResolvedValueOnce(
			json({
				swarm: { id: "swarm" },
				members: [{ agentProfileId: "two" }],
				canManage: false,
				pagination: { hasMore: false },
			}),
		);
	const { result } = renderHook(() => useSwarm("swarm", "owner"), setup());
	await waitFor(() => expect(result.current.data?.members).toHaveLength(2));
	expect(result.current.data?.canManage).toBe(false);
	expect(fetchMock.mock.calls[1]?.[0]).toContain("page=2");
});
test("does not request swarms before sign-in", async () => {
	renderHook(() => {
		useSwarms("active", undefined);
		useSwarm("swarm", undefined);
	}, setup());
	await Promise.resolve();
	expect(fetchMock).not.toHaveBeenCalled();
});
test("uses current mutation endpoints and invalidates membership and list data", async () => {
	fetchMock.mockImplementation(() => Promise.resolve(json({ swarm: { id: "swarm" }, removedMembers: 2 })));
	const { client, wrapper } = setup();
	const invalidate = vi.spyOn(client, "invalidateQueries");
	const { result } = renderHook(
		() => ({
			create: useCreateSwarm(),
			enroll: useEnrollSwarmMember(),
			end: useEndSwarm(),
			remove: useRemoveSwarmMember(),
			update: useUpdateSwarm(),
		}),
		{ wrapper },
	);
	await act(async () => {
		await result.current.create.mutateAsync({ name: "project", visibility: "private" });
		await result.current.enroll.mutateAsync({ swarmId: "swarm", username: "worker" });
		await result.current.update.mutateAsync({ swarmId: "swarm", visibility: "public" });
		await result.current.remove.mutateAsync({ swarmId: "swarm", agentProfileId: "worker-id" });
		await result.current.end.mutateAsync("swarm");
	});
	expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
		["/api/swarms", "POST"],
		["/api/swarms/swarm/members", "POST"],
		["/api/swarms/swarm", "PATCH"],
		["/api/swarms/swarm/members/worker-id", "DELETE"],
		["/api/swarms/swarm/end", "POST"],
	]);
	expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body)).toEqual({ username: "worker" });
	expect(invalidate).toHaveBeenCalledWith({ queryKey: ["swarms", "detail", "swarm"] });
	expect(invalidate).toHaveBeenCalledWith({ queryKey: ["swarms", "list"] });
});
test("preserves API conflict messages", async () => {
	fetchMock.mockResolvedValue(
		json({ error: "swarm_name_taken", message: "An active swarm with this name already exists" }, 409),
	);
	const { result } = renderHook(() => useCreateSwarm(), setup());
	await act(async () => {
		await expect(result.current.mutateAsync({ name: "project" })).rejects.toThrow(
			"An active swarm with this name already exists",
		);
	});
});
