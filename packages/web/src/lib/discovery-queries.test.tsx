import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserApi } from "@/lib/api-client";
import { usePrincipalsSearch } from "./discovery-queries";

function createWrapper() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return function Wrapper({ children }: PropsWithChildren) {
		return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
	};
}

afterEach(() => vi.restoreAllMocks());

describe("usePrincipalsSearch", () => {
	it("uses the people/org endpoint for the debounced principal query", async () => {
		const searchPrincipals = vi.spyOn(browserApi, "searchPrincipals").mockResolvedValue({
			data: [],
			pagination: { page: 1, pageSize: 12, total: 0, totalPages: 0 },
		});

		const { result } = renderHook(() => usePrincipalsSearch({ viewerId: "viewer-a", query: "acme", pageSize: 12 }), {
			wrapper: createWrapper(),
		});

		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(searchPrincipals).toHaveBeenCalledWith({ q: "acme", page: 1, pageSize: 12 });
	});
});
