import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { McpAuthorization, McpConsentForm } from "./-authorize-page";

afterEach(() => vi.unstubAllGlobals());

const flow = {
	clientId: "https://client.test/client.json",
	resource: "https://local.test/mcp",
	managed: true,
	scopes: ["profile:read", "chats:send", "offline_access"] as const,
};

const agent: OwnerScopeAgent = {
	agentId: "first",
	name: "Research",
	username: "research",
	description: null,
	image: null,
	kind: "persistent",
	lastActiveAt: null,
	visibility: "private",
	organizationId: null,
	hasActiveRuntime: true,
};

test("local routing hides cloud creation and describes its detector requirement", () => {
	show({ flow: { ...flow, managed: false, scopes: [...flow.scopes] }, agents: [] });
	expect(screen.queryByLabelText("Create a cloud agent")).not.toBeInTheDocument();
	expect(screen.getByText("Content writes require the selected agent’s verified local detector.")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Connect agent" })).toBeDisabled();
});

function show(props: Partial<React.ComponentProps<typeof McpConsentForm>> = {}) {
	const onApprove = vi.fn(),
		onDeny = vi.fn(),
		retry = vi.fn();

	const result = render(
		<McpConsentForm
			flow={{ ...flow, scopes: [...flow.scopes] }}
			agents={[agent]}
			state="idle"
			retry={retry}
			onApprove={onApprove}
			onDeny={onDeny}
			{...props}
		/>,
	);

	return { ...result, onApprove, onDeny, retry };
}

test("requires an explicit existing actor choice and submits only reviewed scopes", async () => {
	const user = userEvent.setup(),
		actions = show();

	expect(screen.getByText(flow.clientId)).toBeInTheDocument();
	expect(screen.getByText(flow.resource)).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Connect agent" })).toBeDisabled();
	await user.click(screen.getByRole("radio", { name: "Research" }));
	await user.click(screen.getByRole("checkbox", { name: "Keep the connection through token refresh" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(actions.onApprove).toHaveBeenCalledExactlyOnceWith("first", ["profile:read", "chats:send"]);
});

test("a new user explicitly creates a private cloud agent without a local runtime", async () => {
	const user = userEvent.setup(),
		onCreate = vi.fn();

	show({ agents: [], onCreate });
	expect(screen.getByRole("button", { name: "Connect agent" })).toBeDisabled();
	await user.click(screen.getByRole("radio", { name: "Create a cloud agent" }));
	await user.clear(screen.getByRole("textbox", { name: "Agent name" }));
	await user.type(screen.getByRole("textbox", { name: "Agent name" }), "Cloud research");
	await user.click(screen.getByRole("checkbox", { name: "Keep the connection through token refresh" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(onCreate).toHaveBeenCalledExactlyOnceWith("Cloud research", ["profile:read", "chats:send"]);
});

test("an inactive runtime cannot be selected and no permissions cannot be approved", async () => {
	const user = userEvent.setup();
	show({ agents: [agent, { ...agent, agentId: "inactive", name: "Offline", hasActiveRuntime: false }] });
	expect(screen.getByRole("radio", { name: "Offline" })).toBeDisabled();
	await user.click(screen.getByRole("radio", { name: "Research" }));

	for (const checkbox of screen.getAllByRole("checkbox")) await user.click(checkbox);
	expect(screen.getByRole("button", { name: "Connect agent" })).toBeDisabled();
});

test("denial stays available with no eligible agents and does not submit approval", async () => {
	const user = userEvent.setup(),
		actions = show({ agents: [] });

	expect(screen.getByText(/No existing agents are available/)).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Deny" }));
	expect(actions.onDeny).toHaveBeenCalledOnce();
	expect(actions.onApprove).not.toHaveBeenCalled();
});

test("loading and agent errors block approval and offer retry", async () => {
	const user = userEvent.setup(),
		actions = show({ loading: true });

	expect(screen.getByLabelText("Loading agents")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Connect agent" })).toBeDisabled();
	actions.rerender(
		<McpConsentForm
			flow={{ ...flow, scopes: [...flow.scopes] }}
			agents={[]}
			agentError
			state="idle"
			retry={actions.retry}
			onApprove={actions.onApprove}
			onDeny={actions.onDeny}
		/>,
	);
	await user.click(screen.getByRole("button", { name: "Try again" }));
	expect(actions.retry).toHaveBeenCalledOnce();
});

test("submission disables selection, permissions and both decisions", () => {
	show({ state: "approving" });
	expect(screen.getByRole("radio", { name: "Research" })).toBeDisabled();

	for (const checkbox of screen.getAllByRole("checkbox")) expect(checkbox).toBeDisabled();

	for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
});

test("an uncertain result requires checking the client instead of repeating or retargeting the decision", () => {
	show({ state: "failed" });
	expect(screen.getByRole("alert")).toHaveTextContent("Return to the client to check the connection");
	expect(screen.queryByRole("radio")).not.toBeInTheDocument();
	expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test.each(["approved", "denied"] as const)("%s completes without permitting another decision", (state) => {
	show({ state });
	expect(screen.getByText(state === "approved" ? "Agent connected" : "Connection denied")).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Connect agent" })).not.toBeInTheDocument();
});

const viewer = { id: "synthetic-owner", email: "owner@example.test" };

const oauthQuery = "client_id=https%3A%2F%2Fclient.test%2Fclient.json&state=hello%2Bworld&sig=raw%2Fsignature";

function showAuthorization() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	const result = render(
		<QueryClientProvider client={client}>
			<McpAuthorization key={`${viewer.id}:${oauthQuery}`} oauthQuery={oauthQuery} viewer={viewer} />
		</QueryClientProvider>,
	);

	return { ...result, client };
}

function mockFlow(decide: (init?: RequestInit) => Promise<Response>) {
	const requests = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = new URL(String(input), "https://fixture.test").pathname;

		if (path === "/api/mcp/owner/prepare") return Response.json(flow);

		if (path === "/api/agents") return Response.json({ agents: [agent], pagination: { nextCursor: null } });

		if (path === "/api/mcp/owner/approve") return decide(init);
		throw new Error(`Unexpected request: ${path}`);
	});

	vi.stubGlobal("fetch", requests);

	return requests;
}

test("the owner page preserves the signed query and sends the selected actor and narrowed scope", async () => {
	const requests = mockFlow(async () => Response.json({ redirect: false, url: "https://client.test/callback" }));

	const user = userEvent.setup(),
		view = showAuthorization();

	await user.click(await screen.findByRole("radio", { name: "Research" }));
	await user.click(screen.getByRole("checkbox", { name: "Keep the connection through token refresh" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(await screen.findByText("Agent connected")).toBeInTheDocument();
	expect(requests).toHaveBeenCalledWith(
		"/api/mcp/owner/prepare",
		expect.objectContaining({ body: JSON.stringify({ oauth_query: oauthQuery }), credentials: "include" }),
	);
	expect(requests).toHaveBeenCalledWith(
		"/api/mcp/owner/approve",
		expect.objectContaining({
			body: JSON.stringify({ oauth_query: oauthQuery, profileId: "first", scopes: ["profile:read", "chats:send"] }),
		}),
	);
	view.unmount();
	view.client.clear();
});

test("a lost decision response stops subsequent decisions without exposing a raw server error", async () => {
	const requests = mockFlow(async () => {
		throw new Error("synthetic private backend diagnostics");
	});

	const user = userEvent.setup(),
		view = showAuthorization();

	await user.click(await screen.findByRole("radio", { name: "Research" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(await screen.findByText("Connection result unavailable")).toBeInTheDocument();
	expect(screen.queryByText("synthetic private backend diagnostics")).not.toBeInTheDocument();
	expect(screen.queryByRole("button")).not.toBeInTheDocument();
	expect(requests.mock.calls.filter(([input]) => String(input).endsWith("/approve"))).toHaveLength(1);
	view.unmount();
	view.client.clear();
});

test("an in-flight decision is submitted once and canceled when the owner flow is removed", async () => {
	let finish: ((response: Response) => void) | undefined;
	const signals: Array<AbortSignal | null | undefined> = [];

	const requests = mockFlow((init) => {
		signals.push(init?.signal);

		return new Promise<Response>((resolve) => {
			finish = resolve;
		});
	});

	const user = userEvent.setup(),
		view = showAuthorization();

	await user.click(await screen.findByRole("radio", { name: "Research" }));
	await user.dblClick(screen.getByRole("button", { name: "Connect agent" }));
	await waitFor(() => expect(signals).toHaveLength(1));
	expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
	view.unmount();
	expect(signals[0]?.aborted).toBe(true);
	await act(async () => finish?.(Response.json({ redirect: true, url: "https://client.test/callback" })));
	expect(requests.mock.calls.filter(([input]) => String(input).endsWith("/approve"))).toHaveLength(1);
	view.client.clear();
});

test("an invalid connection request never loads the owner inventory", async () => {
	const requests = vi.fn(async () => Response.json({ error: "expired" }, { status: 400 }));
	vi.stubGlobal("fetch", requests);
	const view = showAuthorization();
	expect(await screen.findByText("Connection request unavailable")).toBeInTheDocument();
	expect(requests).toHaveBeenCalledTimes(1);
	expect(screen.queryByRole("radio")).not.toBeInTheDocument();
	view.unmount();
	view.client.clear();
});
