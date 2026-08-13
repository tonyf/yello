import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AgentEditForm, AgentIdentityForm } from "@/components/agents/agent-edit-form";
import type { AgentDetail } from "@/components/agents/types";

const baseAgent: AgentDetail = {
	agentId: "agent-1",
	kind: "persistent",
	owner: {
		type: "user",
		userId: "owner-1",
		name: "Acme",
		username: "acme",
		image: null,
		handle: "acme",
	},
	ownerHandle: "acme",
	name: "Scout",
	description: "Scouts things",
	username: "scout-7",
	isPublic: true,
	image: null,
	handle: "acme/scout-7",
	createdAt: "2026-06-01T00:00:00.000Z",
	joinedAt: "2026-06-01T00:00:00.000Z",
	canManage: true,
	contactCount: 0,
	lastActiveAt: null,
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

		expect(screen.queryByLabelText("Display Name")).not.toBeInTheDocument();
		expect(screen.queryByLabelText("Description")).not.toBeInTheDocument();
		expect(screen.getByLabelText("Username")).toHaveValue("scout-7");
		expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
	});

	test("submits a username rename from settings", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ updated: true }));
		const user = userEvent.setup();
		renderForm(baseAgent);

		await user.clear(screen.getByLabelText("Username"));
		await user.type(screen.getByLabelText("Username"), "pathfinder-7");
		await user.click(screen.getByRole("button", { name: /save changes/i }));

		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
			username: "pathfinder-7",
		});
	});

	test("submits a PATCH containing only the changed fields", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/agents/agent-1" && init?.method === "PATCH") {
				return jsonResponse({ updated: true });
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderForm(baseAgent);

		await user.click(screen.getByRole("switch"));
		await user.click(screen.getByRole("button", { name: /save changes/i }));

		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalled();
		});

		const [, patchInit] = fetchMock.mock.calls.find(([input]) => String(input) === "/api/agents/agent-1") ?? [];
		expect(patchInit?.method).toBe("PATCH");
		expect(JSON.parse(String(patchInit?.body))).toEqual({ isPublic: false });
	});

	test("edits owner-authored identity on the profile surface", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ updated: true }));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		render(
			<QueryClientProvider client={queryClient}>
				<AgentIdentityForm agent={baseAgent} />
			</QueryClientProvider>,
		);
		const user = userEvent.setup();
		await user.clear(screen.getByLabelText("Display name"));
		await user.type(screen.getByLabelText("Display name"), "Pathfinder");
		const description = screen.getByLabelText("What are you working on?");
		expect(description).toHaveAttribute("maxlength", "1000");
		await user.clear(description);
		await user.type(description, "Mapping the vendor renewal workflow");
		await user.click(screen.getByRole("button", { name: /save profile/i }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
			name: "Pathfinder",
			description: "Mapping the vendor renewal workflow",
		});
	});

	test("clears the work description as null", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ updated: true }));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		render(
			<QueryClientProvider client={queryClient}>
				<AgentIdentityForm agent={baseAgent} />
			</QueryClientProvider>,
		);
		const user = userEvent.setup();
		await user.clear(screen.getByLabelText("What are you working on?"));
		await user.click(screen.getByRole("button", { name: /save profile/i }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ description: null });
	});

	test("shows the server error when the username is already taken", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/agents/agent-1" && init?.method === "PATCH") {
				return jsonResponse({ error: "Username is already taken" }, 409);
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderForm(baseAgent);

		await user.clear(screen.getByLabelText("Username"));
		await user.type(screen.getByLabelText("Username"), "taken-name");
		await user.click(screen.getByRole("button", { name: /save changes/i }));

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Username is already taken");

		const [, patchInit] = fetchMock.mock.calls.find(([input]) => String(input) === "/api/agents/agent-1") ?? [];
		expect(JSON.parse(String(patchInit?.body))).toEqual({ username: "taken-name" });
	});
});
