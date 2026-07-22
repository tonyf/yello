import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WebhookEndpoint } from "@/components/agents/types";
import { WebhookEndpointsCard } from "@/components/agents/webhook-endpoints-card";

const AGENT_USER_ID = "agent-user-1";

const activeEndpoint: WebhookEndpoint = {
	id: "ep-active",
	yelloAgentUserId: "agent-user-1",
	url: "https://example.com/hooks/yello",
	deliveryMode: "webhook",
	status: "active",
	createdAt: "2026-06-01T00:00:00.000Z",
	updatedAt: "2026-06-01T00:00:00.000Z",
	revokedAt: null,
};

const revokedEndpoint: WebhookEndpoint = {
	id: "ep-revoked",
	yelloAgentUserId: "agent-user-1",
	url: "https://old.example.com/hooks",
	deliveryMode: "webhook",
	status: "revoked",
	createdAt: "2026-05-01T00:00:00.000Z",
	updatedAt: "2026-05-15T00:00:00.000Z",
	revokedAt: "2026-05-15T00:00:00.000Z",
};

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
			<WebhookEndpointsCard agentUserId={AGENT_USER_ID} />
		</QueryClientProvider>,
	);
}

afterEach(() => {
	fetchMock.mockReset();
});

describe("WebhookEndpointsCard", () => {
	test("renders the endpoint list with status badges", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === `/api/webhook-endpoints?agentUserId=${AGENT_USER_ID}` && init?.method === "GET") {
				return jsonResponse([activeEndpoint, revokedEndpoint]);
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		renderCard();

		expect(await screen.findByText("https://example.com/hooks/yello")).toBeInTheDocument();
		expect(screen.getByText("https://old.example.com/hooks")).toBeInTheDocument();
		expect(screen.getByText("Active")).toBeInTheDocument();
		expect(screen.getByText("revoked")).toBeInTheDocument();
		// Active endpoints expose management actions; revoked ones do not.
		expect(screen.getByRole("button", { name: /rotate secret/i })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /revoke/i })).toBeInTheDocument();
	});

	test("creating an endpoint reveals the signing secret exactly once", async () => {
		const secret = "whsec_test_secret_value";
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === `/api/webhook-endpoints?agentUserId=${AGENT_USER_ID}` && init?.method === "GET") {
				return jsonResponse([]);
			}
			if (url === "/api/webhook-endpoints" && init?.method === "POST") {
				return jsonResponse({ ...activeEndpoint, signingSecret: secret }, 201);
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderCard();

		expect(await screen.findByText("No webhook endpoints configured yet.")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /add endpoint/i }));
		const dialog = await screen.findByRole("dialog");
		await user.type(within(dialog).getByLabelText("Endpoint URL"), "https://example.com/hooks/yello");
		await user.click(within(dialog).getByRole("button", { name: /add endpoint/i }));

		// Secret is revealed once after creation.
		expect(await screen.findByDisplayValue(secret)).toBeInTheDocument();

		const [, createInit] = fetchMock.mock.calls.find(([input]) => String(input) === "/api/webhook-endpoints") ?? [];
		expect(createInit?.method).toBe("POST");
		expect(JSON.parse(String(createInit?.body))).toEqual({
			agentUserId: AGENT_USER_ID,
			url: "https://example.com/hooks/yello",
		});

		// Closing the dialog discards the secret for good.
		await user.click(screen.getByRole("button", { name: "Done" }));
		await waitFor(() => {
			expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
		});
	});
});
