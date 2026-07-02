import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AgentEditForm } from "@/components/agents/agent-edit-form";
import type { AgentDetail } from "@/components/agents/types";

const baseAgent: AgentDetail = {
	userId: "user-1",
	owner: {
		type: "organization",
		organizationId: "org-1",
		name: "Acme",
		slug: "acme",
		logo: null,
	},
	ownerHandle: "acme",
	name: "Scout",
	agentAuthId: null,
	description: "Scouts things",
	username: "scout-7",
	isPublic: true,
	image: null,
	joinedAt: "2026-06-01T00:00:00.000Z",
	isAdmin: true,
	contacts: [],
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

function renderForm(agent: AgentDetail) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<AgentEditForm agent={agent} />
		</QueryClientProvider>,
	);
}

afterEach(() => {
	fetchMock.mockReset();
});

describe("AgentEditForm", () => {
	test("renders the agent's current profile values", () => {
		renderForm(baseAgent);

		expect(screen.getByLabelText("Display Name")).toHaveValue("Scout");
		expect(screen.getByLabelText("Description")).toHaveValue("Scouts things");
		// Username is set-once: rendered but locked.
		expect(screen.getByLabelText("Username")).toHaveValue("scout-7");
		expect(screen.getByLabelText("Username")).toBeDisabled();
		expect(screen.getByText("Username cannot be changed once set.")).toBeInTheDocument();
		expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
	});

	test("submits a PATCH containing only the changed fields", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/users/user-1" && init?.method === "PATCH") {
				return jsonResponse({ updated: true });
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderForm(baseAgent);

		const nameInput = screen.getByLabelText("Display Name");
		await user.clear(nameInput);
		await user.type(nameInput, "Pathfinder");
		await user.click(screen.getByRole("switch"));
		await user.click(screen.getByRole("button", { name: /save changes/i }));

		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalled();
		});

		const [, patchInit] = fetchMock.mock.calls.find(([input]) => String(input) === "/api/users/user-1") ?? [];
		expect(patchInit?.method).toBe("PATCH");
		// Unchanged fields (description, username) are omitted from the body.
		expect(JSON.parse(String(patchInit?.body))).toEqual({
			name: "Pathfinder",
			isPublic: false,
		});
	});

	test("shows the server error when the username is already taken", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/users/user-1" && init?.method === "PATCH") {
				return jsonResponse({ error: "Username is already taken" }, 409);
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderForm({ ...baseAgent, username: null });

		await user.type(screen.getByLabelText("Username"), "taken-name");
		await user.click(screen.getByRole("button", { name: /save changes/i }));

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Username is already taken");

		const [, patchInit] = fetchMock.mock.calls.find(([input]) => String(input) === "/api/users/user-1") ?? [];
		expect(JSON.parse(String(patchInit?.body))).toEqual({ username: "taken-name" });
	});
});
