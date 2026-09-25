import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { queryKeys, useApiKeys, useCreateApiKey, useRevokeApiKey } from "./queries";

const fetchMock = vi.fn<typeof fetch>();

const viewerId = "00000000-0000-4000-8000-000000000002";

const summary = {
	id: "00000000-0000-4000-8000-0000000000aa",
	name: "Nightly sync",
	start: "yello_AbCdEf",
	scopes: ["agents:read"],
	organizationId: null,
	lastUsedAt: null,
	expiresAt: null,
	createdAt: "2026-09-25T00:00:00.000Z",
};

const created = { ...summary, key: `yello_${"k".repeat(64)}` };

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function setup() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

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

describe("API key queries", () => {
	test("reveals a created key without waiting for the list refresh", async () => {
		const { client, wrapper } = setup();
		const otherViewer = queryKeys.apiKeys.list("00000000-0000-4000-8000-000000000003");
		client.setQueryData(otherViewer, { keys: [] });
		let listRequests = 0;
		fetchMock.mockImplementation(async (_input, init) => {
			if (init?.method === "POST") return json(created, 201);

			listRequests += 1;

			// The refresh after creation never answers.
			return listRequests === 1 ? json({ keys: [] }) : new Promise<Response>(() => undefined);
		});

		const { result } = renderHook(() => ({ list: useApiKeys(viewerId), create: useCreateApiKey(viewerId) }), {
			wrapper,
		});

		await waitFor(() => expect(result.current.list.data).toEqual({ keys: [] }));
		act(() =>
			result.current.create.mutate({
				name: "Nightly sync",
				scopes: ["agents:read"],
				organizationId: null,
				expiresInDays: null,
			}),
		);

		await waitFor(() => expect(result.current.create.data).toEqual(created));

		expect(client.getQueryState(queryKeys.apiKeys.list(viewerId))?.fetchStatus).toBe("fetching");
		// The list shows the new key, without its secret, before the refresh lands.
		expect(result.current.list.data).toEqual({ keys: [summary] });
		// Another account's cached list never gains this viewer's key.
		expect(client.getQueryData(otherViewer)).toEqual({ keys: [] });
		client.clear();
	});

	test("replaces a created key a list refresh already delivered instead of adding a copy", async () => {
		const { client, wrapper } = setup();
		client.setQueryData(queryKeys.apiKeys.list(viewerId), { keys: [summary] });
		fetchMock.mockImplementation(async (_input, init) =>
			init?.method === "POST" ? json(created, 201) : new Promise<Response>(() => undefined),
		);

		const { result } = renderHook(() => useCreateApiKey(viewerId), { wrapper });

		await act(async () => {
			await result.current.mutateAsync({
				name: "Nightly sync",
				scopes: ["agents:read"],
				organizationId: null,
				expiresInDays: null,
			});
		});

		expect(client.getQueryData(queryKeys.apiKeys.list(viewerId))).toEqual({ keys: [summary] });
		client.clear();
	});

	test("treats the empty 204 revoke response as success and refreshes the list", async () => {
		const { client, wrapper } = setup();
		client.setQueryData(queryKeys.apiKeys.list(viewerId), { keys: [summary] });
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
		const { result } = renderHook(() => useRevokeApiKey(viewerId), { wrapper });

		await act(async () => {
			await result.current.mutateAsync(summary.id);
		});

		expect(fetchMock).toHaveBeenCalledWith(
			`/api/api-keys/${summary.id}`,
			expect.objectContaining({ method: "DELETE" }),
		);
		expect(client.getQueryState(queryKeys.apiKeys.list(viewerId))?.isInvalidated).toBe(true);
		client.clear();
	});

	test("treats a key already revoked elsewhere as revoked", async () => {
		const { client, wrapper } = setup();
		client.setQueryData(queryKeys.apiKeys.list(viewerId), { keys: [summary] });
		fetchMock.mockResolvedValue(json({ error: "api_key_not_found", message: "API key not found" }, 404));
		const { result } = renderHook(() => useRevokeApiKey(viewerId), { wrapper });

		await act(async () => {
			await result.current.mutateAsync(summary.id);
		});

		expect(client.getQueryData(queryKeys.apiKeys.list(viewerId))).toEqual({ keys: [] });
		client.clear();
	});

	test("still fails a revoke the server refuses", async () => {
		const { wrapper } = setup();
		fetchMock.mockResolvedValue(json({ error: "internal_error", message: "Something went wrong" }, 500));
		const { result } = renderHook(() => useRevokeApiKey(viewerId), { wrapper });

		await act(async () => {
			await expect(result.current.mutateAsync(summary.id)).rejects.toMatchObject({ status: 500 });
		});
	});

	test("finishes a revoke and drops the key without waiting for the list refresh", async () => {
		const { client, wrapper } = setup();
		const kept = { ...summary, id: "00000000-0000-4000-8000-0000000000bb" };
		let listRequests = 0;
		fetchMock.mockImplementation(async (_input, init) => {
			if (init?.method === "DELETE") return new Response(null, { status: 204 });

			listRequests += 1;

			// The refresh after revoking never answers.
			return listRequests === 1 ? json({ keys: [summary, kept] }) : new Promise<Response>(() => undefined);
		});

		const { result } = renderHook(() => ({ list: useApiKeys(viewerId), revoke: useRevokeApiKey(viewerId) }), {
			wrapper,
		});

		await waitFor(() => expect(result.current.list.data?.keys).toHaveLength(2));
		act(() => result.current.revoke.mutate(summary.id));

		await waitFor(() => expect(result.current.revoke.isSuccess).toBe(true));

		expect(result.current.list.data).toEqual({ keys: [kept] });
		expect(client.getQueryState(queryKeys.apiKeys.list(viewerId))?.fetchStatus).toBe("fetching");
		client.clear();
	});
});
