import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { RuntimeApprovalError } from "@/lib/queries";
import { DeviceApprovePage } from "@/routes/device/approve";

const mocks = vi.hoisted(() => ({
	approve: vi.fn(),
	deny: vi.fn(),
	fetch: vi.fn(),
	search: { agent_id: "auth-agent-1", code: "ABCD-1234", user_code: undefined as string | undefined },
	session: {
		user: { id: "user-1", name: "Alice", email: "alice@example.com", username: "alice" },
	},
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (config: Record<string, unknown>) => ({
		...config,
		useSearch: () => mocks.search,
		useRouteContext: () => ({ session: mocks.session }),
	}),
	redirect: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/lib/auth-client", () => ({
	authClient: { getSession: vi.fn() },
}));

vi.mock("@/lib/queries", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/queries")>();
	return {
		...actual,
		usePendingAgentRuntime: () => ({
			data: {
				runtime: {
					authAgentId: "auth-agent-1",
					name: "Local Runtime",
					status: "pending",
					mode: "local",
					authHostId: "host-1",
					hostName: "Developer Mac",
					hostStatus: "active",
				},
				capabilities: [],
				requestedCapabilities: ["chats:send", "contacts:list"],
				creatableScopes: [{ type: "personal" }],
				manageableAgents: [{ userId: "yello-agent-1", name: "Helper", username: "helper", ownerHandle: "alice" }],
			},
			isPending: false,
			error: null,
		}),
		useApproveAgentRuntime: () => ({ mutateAsync: mocks.approve, isPending: false }),
		useDenyAgentRuntime: () => ({ mutateAsync: mocks.deny, isPending: false }),
	};
});

function jsonResponse(body: unknown, init?: ResponseInit) {
	return new Response(JSON.stringify(body), {
		status: init?.status ?? 200,
		headers: { "Content-Type": "application/json" },
	});
}

async function chooseExistingAgent(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("combobox", { name: "Act as" }));
	await user.click(await screen.findByRole("option", { name: "Helper (alice/helper)" }));
}

async function chooseNewAgent(user: ReturnType<typeof userEvent.setup>, name = "New Helper") {
	await user.click(screen.getByRole("button", { name: "New agent" }));
	await user.type(screen.getByLabelText("Display name"), name);
}

function renderPage() {
	return render(<DeviceApprovePage />);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.search.agent_id = "auth-agent-1";
	mocks.search.code = "ABCD-1234";
	mocks.search.user_code = undefined;
	mocks.approve.mockResolvedValue({ ok: true });
	mocks.deny.mockResolvedValue({ ok: true });
	mocks.fetch.mockImplementation(() => Promise.reject(new Error("Unexpected fetch")));
	vi.stubGlobal("fetch", mocks.fetch);
});

describe("DeviceApprovePage", () => {
	test("renders pending runtime metadata and the approval form", () => {
		renderPage();

		expect(screen.getByRole("heading", { name: "Connect Agent Runtime" })).toBeInTheDocument();
		expect(screen.getByText("Local Runtime")).toBeInTheDocument();
		expect(screen.getByText(/Developer Mac/)).toBeInTheDocument();
		expect(screen.getByText("ABCD-1234")).toBeInTheDocument();
		expect(screen.getByText("chats:send")).toBeInTheDocument();
		expect(screen.getByText("contacts:list")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
	});

	test("approves an existing agent with the exact runtime payload", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseExistingAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() =>
			expect(mocks.approve).toHaveBeenCalledWith({
				authAgentId: "auth-agent-1",
				userCode: "ABCD-1234",
				yelloAgentUserId: "yello-agent-1",
				capabilities: ["chats:send", "contacts:list"],
			}),
		);
		expect(await screen.findByText("Runtime Connected")).toBeInTheDocument();
		expect(mocks.toast.success).toHaveBeenCalledWith("Agent runtime connected");
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	test("denies with the exact runtime payload", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseExistingAgent(user);

		await user.click(screen.getByRole("button", { name: "Deny" }));

		await waitFor(() =>
			expect(mocks.deny).toHaveBeenCalledWith({
				authAgentId: "auth-agent-1",
				userCode: "ABCD-1234",
				yelloAgentUserId: "yello-agent-1",
				reason: "Denied from Yello device approval page",
			}),
		);
		expect(await screen.findByText("Request Denied")).toBeInTheDocument();
		expect(mocks.toast.info).toHaveBeenCalledWith("Agent runtime denied");
	});

	test("prevents a second approval while the first request is active", async () => {
		let resolveApproval!: (value: unknown) => void;
		mocks.approve.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveApproval = resolve;
				}),
		);
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseExistingAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));
		const connecting = await screen.findByRole("button", { name: "Connecting..." });
		expect(connecting).toBeDisabled();
		await user.click(connecting);
		expect(mocks.approve).toHaveBeenCalledTimes(1);

		resolveApproval({ ok: true });
		expect(await screen.findByText("Runtime Connected")).toBeInTheDocument();
	});

	test("creates and approves a new agent without rollback", async () => {
		mocks.fetch.mockResolvedValueOnce(jsonResponse({ agentUserId: "created-agent-1" }));
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseNewAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() => expect(mocks.approve).toHaveBeenCalledTimes(1));
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		const [url, init] = mocks.fetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("/api/users");
		expect(init).toMatchObject({ method: "POST", credentials: "include" });
		expect(JSON.parse(String(init.body))).toEqual({
			agentName: "New Helper",
			owner: { type: "user" },
			isPublic: false,
		});
		expect(mocks.approve).toHaveBeenCalledWith({
			authAgentId: "auth-agent-1",
			userCode: "ABCD-1234",
			yelloAgentUserId: "created-agent-1",
			capabilities: ["chats:send", "contacts:list"],
		});
		expect(await screen.findByText("Runtime Connected")).toBeInTheDocument();
	});

	test("rolls back a new agent after a definitive approval failure", async () => {
		mocks.fetch
			.mockResolvedValueOnce(jsonResponse({ agentUserId: "created-agent-1" }))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));
		mocks.approve.mockRejectedValue(new RuntimeApprovalError("Code expired", true));
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseNewAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		expect(await screen.findByText("Code expired")).toBeInTheDocument();
		expect(mocks.fetch).toHaveBeenNthCalledWith(
			2,
			"/api/users/created-agent-1",
			expect.objectContaining({ method: "DELETE", credentials: "include", body: undefined }),
		);
		expect(mocks.toast.error).toHaveBeenCalledWith("Code expired");
	});

	test.each([
		["an ambiguous runtime failure", new RuntimeApprovalError("Approval state is uncertain", false)],
		["an unclassified failure", new Error("Connection interrupted")],
	])("preserves a new agent after %s", async (_label, failure) => {
		mocks.fetch.mockResolvedValueOnce(jsonResponse({ agentUserId: "created-agent-1" }));
		mocks.approve.mockRejectedValue(failure);
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseNewAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		expect(await screen.findByText(failure.message)).toBeInTheDocument();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		expect(mocks.fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
		expect(mocks.toast.error).toHaveBeenCalledWith(failure.message);
	});

	test("reuses the created agent when retrying after an ambiguous approval failure", async () => {
		mocks.fetch.mockResolvedValueOnce(jsonResponse({ agentUserId: "created-agent-1" }));
		mocks.approve
			.mockRejectedValueOnce(new RuntimeApprovalError("Approval state is uncertain", false))
			.mockResolvedValueOnce({ ok: true });
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseNewAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));
		expect(await screen.findByText("Approval state is uncertain")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Approve" }));

		expect(await screen.findByText("Runtime Connected")).toBeInTheDocument();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		expect(mocks.approve).toHaveBeenCalledTimes(2);
		expect(mocks.approve).toHaveBeenLastCalledWith({
			authAgentId: "auth-agent-1",
			userCode: "ABCD-1234",
			yelloAgentUserId: "created-agent-1",
			capabilities: ["chats:send", "contacts:list"],
		});
	});

	test("makes malformed successful agent creation terminal instead of creating a duplicate", async () => {
		mocks.fetch.mockResolvedValueOnce(jsonResponse({ agentUserId: "" }));
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseNewAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		expect(
			await screen.findByText(
				"Agent creation returned an invalid response. Refresh your agents before trying again.",
			),
		).toBeInTheDocument();
		expect(mocks.approve).not.toHaveBeenCalled();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
	});

	test("reports a cleanup warning when eligible rollback fails", async () => {
		mocks.fetch
			.mockResolvedValueOnce(jsonResponse({ agentUserId: "created-agent-1" }))
			.mockResolvedValueOnce(jsonResponse({ error: "delete failed" }, { status: 500 }));
		mocks.approve.mockRejectedValue(new RuntimeApprovalError("Code expired", true));
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseNewAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		const message = "Code expired. The new agent could not be removed automatically.";
		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(mocks.fetch).toHaveBeenCalledTimes(2);
		expect(mocks.toast.error).toHaveBeenCalledWith(message);
	});

	test("does not approve or roll back when agent creation fails", async () => {
		mocks.fetch.mockResolvedValueOnce(jsonResponse({ error: "Username is taken" }, { status: 409 }));
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderPage();
		await chooseNewAgent(user);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		expect(await screen.findByText("Username is taken")).toBeInTheDocument();
		expect(mocks.approve).not.toHaveBeenCalled();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		expect(mocks.fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
		expect(mocks.toast.error).toHaveBeenCalledWith("Username is taken");
	});
});
