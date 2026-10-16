import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { queryKeys, useDeleteAgent, useOwnedAgents, useUpdateAgent } from "./queries";

const fetchMock = vi.fn<typeof fetch>();

const agentId = "00000000-0000-4000-8000-000000000001";

const viewerId = "00000000-0000-4000-8000-000000000002";

const inventoryKey = [...queryKeys.agents.list(), "viewer", viewerId, { search: "", kind: undefined }];

const pagination = { pageSize: 50, nextCursor: null };

/** The owner inventory is cached as server pages. */
const pages = (agents: unknown[]) => ({ pages: [{ agents, pagination }], pageParams: [1] });

const agent = {
	agentId,
	name: "Research worker",
	username: "research",
	description: "A temporary role",
	kind: "ephemeral",
	visibility: "private",
	organizationId: null,
	image: null,
	lastActiveAt: "2026-09-05T00:00:00.000Z",
	hasActiveRuntime: true,
	origin: null,
};

const sibling = { ...agent, agentId: "sibling", username: "sibling" };

const deletedChatIds = ["removed-chat", "not-in-list"];

const removedChat = { id: "removed-chat", agentAId: agentId, agentBId: "peer" };

const keptChat = { id: "kept-chat", agentAId: "sibling", agentBId: "peer" };

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function setup() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	client.setQueryData(inventoryKey, pages([agent, sibling]));

	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);

	return { client, wrapper };
}

beforeEach(() => {
	fetchMock.mockReset();
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("human agent management queries", () => {
	test("saves through the owner API and refreshes profile, chat, swarm, and discovery projections", async () => {
		const { client, wrapper } = setup();
		const otherInventory = [...queryKeys.agents.list(), "viewer", "another-owner", { search: "", kind: undefined }];
		client.setQueryData(otherInventory, pages([{ ...sibling, name: "Another owner's agent" }]));

		const related = [
			queryKeys.profiles.agent("owner", "research"),
			queryKeys.connections.lists(),
			queryKeys.connections.eligibilities(),
			["swarms", "detail", "swarm"],
			queryKeys.chats.detail("chat"),
		];

		for (const key of related) client.setQueryData(key, { cached: true });

		const changes = {
			name: "Research assistant",
			username: "assistant",
			description: null,
			kind: "persistent" as const,
		};

		fetchMock.mockResolvedValue(json({ ...agent, ...changes, id: agentId, userId: viewerId }));
		const { result } = renderHook(() => useUpdateAgent(agentId, viewerId), { wrapper });
		await act(async () => {
			await result.current.mutateAsync(changes);
		});
		expect(fetchMock).toHaveBeenCalledWith(
			`/api/agents/${agentId}`,
			expect.objectContaining({
				method: "PATCH",
				credentials: "include",
				body: JSON.stringify(changes),
			}),
		);
		expect(client.getQueryData(inventoryKey)).toEqual(pages([{ ...agent, ...changes }, sibling]));
		expect(client.getQueryData(otherInventory)).toEqual(pages([{ ...sibling, name: "Another owner's agent" }]));

		for (const key of related) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
		client.clear();
	});

	test("keeps the confirmed profile when an edit is rejected", async () => {
		const { client, wrapper } = setup();
		fetchMock.mockResolvedValue(json({ error: "username_taken", message: "Username is already taken" }, 409));
		const { result } = renderHook(() => useUpdateAgent(agentId, viewerId), { wrapper });
		await act(async () => {
			await expect(result.current.mutateAsync({ username: "taken" })).rejects.toThrow("Username is already taken");
		});
		expect(client.getQueryData(inventoryKey)).toEqual(pages([agent, sibling]));
		expect(client.getQueryState(inventoryKey)?.isInvalidated).toBe(false);
		client.clear();
	});

	test("deletes only on submission and removes every affected conversation cache", async () => {
		const { client, wrapper } = setup();
		client.setQueryData(queryKeys.chats.list(), [removedChat, keptChat]);

		const removedKeys = deletedChatIds.flatMap((id) => [
			queryKeys.chats.detail(id),
			queryKeys.chats.grants(id),
			queryKeys.chats.permissionRequests(id),
			queryKeys.chats.policy(id, agentId),
			["chats", "tail", id],
		]);

		for (const key of removedKeys) client.setQueryData(key, { cached: true });
		client.setQueryData(queryKeys.chats.detail("kept-chat"), keptChat);
		client.setQueryData(["swarms", "detail", "swarm"], { id: "swarm" });
		fetchMock.mockResolvedValue(json({ deleted: true, agentId, deletedChatIds }));
		const { result } = renderHook(() => useDeleteAgent(agentId, viewerId), { wrapper });
		expect(fetchMock).not.toHaveBeenCalled();
		await act(async () => {
			await result.current.mutateAsync();
		});
		expect(fetchMock).toHaveBeenCalledWith(
			`/api/agents/${agentId}`,
			expect.objectContaining({
				method: "DELETE",
				credentials: "include",
			}),
		);
		expect(client.getQueryData(inventoryKey)).toEqual(pages([sibling]));
		expect(client.getQueryData(queryKeys.chats.list())).toEqual([keptChat]);

		for (const key of removedKeys) expect(client.getQueryState(key)).toBeUndefined();
		expect(client.getQueryData(queryKeys.chats.detail("kept-chat"))).toEqual(keptChat);
		expect(client.getQueryData(["swarms", "detail", "swarm"])).toEqual({ id: "swarm" });
		client.clear();
	});

	test("retains inventory and conversations after a failed deletion and permits retry", async () => {
		const { client, wrapper } = setup();
		client.setQueryData(queryKeys.chats.list(), [removedChat, keptChat]);
		fetchMock
			.mockResolvedValueOnce(json({ message: "Try again" }, 503))
			.mockResolvedValueOnce(json({ deleted: true, agentId, deletedChatIds }));
		const { result } = renderHook(() => useDeleteAgent(agentId, viewerId), { wrapper });
		await act(async () => {
			await expect(result.current.mutateAsync()).rejects.toThrow("Try again");
		});
		expect(client.getQueryData(inventoryKey)).toEqual(pages([agent, sibling]));
		expect(client.getQueryData(queryKeys.chats.list())).toEqual([removedChat, keptChat]);
		await act(async () => {
			await result.current.mutateAsync();
		});
		expect(client.getQueryData(inventoryKey)).toEqual(pages([sibling]));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		client.clear();
	});

	test("a slow pre-delete inventory response cannot restore the deleted agent", async () => {
		const { client, wrapper } = setup();
		let resolveOld!: (response: Response) => void;
		let reads = 0;
		fetchMock.mockImplementation(async (_input, init) => {
			if (init?.method === "DELETE") return json({ deleted: true, agentId, deletedChatIds });
			reads += 1;

			if (reads === 1)
				return new Promise<Response>((resolve) => {
					resolveOld = resolve;
				});

			return json({ agents: [sibling], pagination });
		});

		const { result, unmount } = renderHook(
			() => ({
				agents: useOwnedAgents(viewerId),
				remove: useDeleteAgent(agentId, viewerId),
			}),
			{ wrapper },
		);

		await waitFor(() => expect(reads).toBe(1));
		await act(async () => {
			await result.current.remove.mutateAsync();
		});
		await act(async () => {
			resolveOld(json({ agents: [agent, sibling], pagination }));
		});
		await waitFor(() => expect(result.current.agents.data).toEqual([sibling]));
		expect(reads).toBe(2);
		unmount();
		client.clear();
	});
});
