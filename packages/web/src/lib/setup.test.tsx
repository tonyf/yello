import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useSetupStatus } from "./setup";

const incomplete = { cliLoggedIn: true, hasAgent: true, hasPublicAgent: false, hasConnection: false };

const complete = { cliLoggedIn: true, hasAgent: true, hasPublicAgent: true, hasConnection: true };

const clients: QueryClient[] = [];

function renderSetup(viewerId: string | undefined = "viewer") {
	vi.useFakeTimers();
	const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
	clients.push(client);

	return renderHook(
		() => {
			const { data, isError } = useSetupStatus(viewerId);

			return { data, isError };
		},
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		},
	);
}

async function advance(ms: number) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

afterEach(() => {
	cleanup();

	for (const client of clients.splice(0)) client.clear();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each([503, 429, "network"])("recovers from initial %s failures without focus or manual refresh", async (failure) => {
	const fetch = vi.fn(async () => {
		if (failure === "network") throw new TypeError("Failed to fetch");

		return Response.json({ error: "Temporarily unavailable" }, { status: Number(failure) });
	});

	vi.stubGlobal("fetch", fetch);
	const hook = renderSetup();
	await advance(1_100);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(hook.result.current.isError).toBe(true);
	expect(hook.result.current.data).toBeUndefined();

	fetch.mockImplementation(async () => Response.json(incomplete));
	await advance(5_000);
	expect(fetch).toHaveBeenCalledTimes(3);
	expect(hook.result.current.isError).toBe(false);
	expect(hook.result.current.data).toEqual(incomplete);

	await advance(5_000);
	expect(fetch).toHaveBeenCalledTimes(4);
	fetch.mockImplementation(async () => Response.json(complete));
	await advance(5_000);
	expect(hook.result.current.data).toEqual(complete);
	await advance(30_000);
	expect(fetch).toHaveBeenCalledTimes(5);
});

it("retains cached progress and resumes polling after a failed refresh", async () => {
	const fetch = vi.fn(async () => Response.json(incomplete));
	vi.stubGlobal("fetch", fetch);
	const hook = renderSetup();
	await advance(1);
	expect(hook.result.current.data).toEqual(incomplete);
	fetch.mockImplementation(async () => Response.json({ error: "Unavailable" }, { status: 503 }));
	await advance(6_100);
	await advance(1);
	expect(fetch).toHaveBeenCalledTimes(3);
	expect(hook.result.current.isError).toBe(true);
	expect(hook.result.current.data).toEqual(incomplete);

	fetch.mockImplementation(async () => Response.json(complete));
	await advance(5_000);
	expect(hook.result.current.isError).toBe(false);
	expect(hook.result.current.data).toEqual(complete);
});

it.each([401, 403, 404])("stops automatic requests after a non-retryable %s response", async (status) => {
	const fetch = vi.fn(async () => Response.json({ error: "Unavailable" }, { status }));
	vi.stubGlobal("fetch", fetch);
	const hook = renderSetup();
	await advance(1);
	expect(hook.result.current.isError).toBe(true);
	await advance(30_000);
	expect(fetch).toHaveBeenCalledOnce();
});
