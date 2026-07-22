import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SignupInvite } from "@/components/agents/types";
import { SignupInvitesCard } from "@/components/signup-invites-card";

const inFuture = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const inPast = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

const invites: SignupInvite[] = [
	{
		id: "inv-pending",
		email: "pending@example.com",
		status: "pending",
		expiresAt: inFuture,
		createdAt: "2026-06-01T00:00:00.000Z",
		acceptedAt: null,
	},
	{
		id: "inv-accepted",
		email: "accepted@example.com",
		status: "accepted",
		expiresAt: inFuture,
		createdAt: "2026-05-20T00:00:00.000Z",
		acceptedAt: "2026-05-21T00:00:00.000Z",
	},
	{
		id: "inv-expired",
		email: "expired@example.com",
		status: "pending",
		expiresAt: inPast,
		createdAt: "2026-05-01T00:00:00.000Z",
		acceptedAt: null,
	},
];

function jsonResponse(body: unknown, status = 200) {
	return {
		ok: status < 400,
		status,
		json: async () => body,
	} as Response;
}

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
vi.stubGlobal("fetch", fetchMock);

function renderCard() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<SignupInvitesCard />
		</QueryClientProvider>,
	);
}

afterEach(() => {
	fetchMock.mockReset();
});

describe("SignupInvitesCard", () => {
	test("renders invite rows with email, status, and expiry", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/signup-invites" && init?.method === "GET") {
				return jsonResponse(invites);
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		renderCard();

		expect(await screen.findByText("pending@example.com")).toBeInTheDocument();
		expect(screen.getByText("accepted@example.com")).toBeInTheDocument();
		expect(screen.getByText("expired@example.com")).toBeInTheDocument();
		expect(screen.getByText("pending")).toBeInTheDocument();
		expect(screen.getByText("accepted")).toBeInTheDocument();
		// Pending invites past their expiry render as expired.
		expect(screen.getByText("expired")).toBeInTheDocument();
		// Only the live pending invite has a revoke action.
		expect(screen.getAllByRole("button", { name: /revoke/i })).toHaveLength(1);
	});

	test("revoking an invite calls the revoke endpoint and refreshes the list", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/signup-invites" && init?.method === "GET") {
				return jsonResponse(invites);
			}
			if (url === "/api/signup-invites/inv-pending/revoke" && init?.method === "POST") {
				return jsonResponse({ ...invites[0], status: "revoked" });
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderCard();

		await user.click(await screen.findByRole("button", { name: /revoke/i }));
		const confirmDialog = await screen.findByRole("alertdialog");
		await user.click(within(confirmDialog).getByRole("button", { name: "Revoke" }));

		await waitFor(() => {
			expect(
				fetchMock.mock.calls.some(
					([input, init]) => String(input) === "/api/signup-invites/inv-pending/revoke" && init?.method === "POST",
				),
			).toBe(true);
		});

		// Mutation success invalidates and refetches the invite list.
		await waitFor(() => {
			const listCalls = fetchMock.mock.calls.filter(([input]) => String(input) === "/api/signup-invites");
			expect(listCalls.length).toBeGreaterThanOrEqual(2);
		});
	});
});
