import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { McpAuthorization, McpCloudConsentForm, McpConsentForm } from "./-authorize-page";

afterEach(() => vi.unstubAllGlobals());

const flow = {
	clientId: "https://client.test/client.json",
	resource: "https://local.test/mcp",
	managed: true,
	chatAgents: false,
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
	origin: null,
};

test("local routing hides cloud creation and describes its detector requirement", () => {
	show({ flow: { ...flow, managed: false, scopes: [...flow.scopes] }, agents: [] });
	expect(screen.queryByLabelText("Create a cloud agent")).not.toBeInTheDocument();
	expect(screen.getByText("Content writes require the selected agent’s verified local detector.")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Review permissions" })).toBeDisabled();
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
			onAgentSearch={vi.fn()}
			{...props}
		/>,
	);

	return { ...result, onApprove, onDeny, retry };
}

async function chooseExisting(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("radio", { name: "Use an existing agent" }));
	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	await user.click(await screen.findByRole("option", { name: /Research/ }));
}

test("requires an explicit existing actor choice and submits only reviewed scopes", async () => {
	const user = userEvent.setup(),
		actions = show();

	await user.click(screen.getByRole("button", { name: "Connection details" }));
	expect(screen.getByText(flow.clientId)).toBeInTheDocument();
	expect(screen.getByText(flow.resource)).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Review permissions" })).toBeDisabled();
	await chooseExisting(user);
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	await user.click(screen.getByRole("button", { name: /Notifications and connection/ }));
	await user.click(screen.getByRole("checkbox", { name: "Keep this connection between sessions" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(actions.onApprove).toHaveBeenCalledExactlyOnceWith("first", ["profile:read", "chats:send"]);
});

test("a new user explicitly creates a private cloud agent without a local runtime", async () => {
	const user = userEvent.setup(),
		onCreate = vi.fn();

	show({ agents: [], onCreate });
	expect(screen.getByRole("button", { name: "Review permissions" })).toBeDisabled();
	await user.click(screen.getByRole("radio", { name: "Create a cloud agent" }));
	await user.clear(screen.getByRole("textbox", { name: "Agent name" }));
	await user.type(screen.getByRole("textbox", { name: "Agent name" }), "Cloud research");
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	await user.click(screen.getByRole("button", { name: /Notifications and connection/ }));
	await user.click(screen.getByRole("checkbox", { name: "Keep this connection between sessions" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(onCreate).toHaveBeenCalledExactlyOnceWith("Cloud research", ["profile:read", "chats:send"]);
});

test("an inactive runtime cannot be selected and no permissions cannot be approved", async () => {
	const user = userEvent.setup();
	show({ agents: [agent, { ...agent, agentId: "inactive", name: "Offline", hasActiveRuntime: false }] });
	await user.click(screen.getByRole("radio", { name: "Use an existing agent" }));
	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	expect(screen.getByRole("option", { name: /Offline/ })).toHaveAttribute("aria-disabled", "true");
	await user.keyboard("{Escape}");
	await chooseExisting(user);
	await user.click(screen.getByRole("button", { name: "Review permissions" }));

	for (const group of ["Profiles and sharing", "Messages and connections", "Notifications and connection"])
		await user.click(screen.getByRole("button", { name: new RegExp(group) }));

	for (const checkbox of screen.getAllByRole("checkbox")) await user.click(checkbox);
	expect(screen.getByRole("button", { name: "Connect agent" })).toBeDisabled();
});

test("denial stays available with no eligible agents and does not submit approval", async () => {
	const user = userEvent.setup(),
		actions = show({ agents: [] });

	await user.click(screen.getByRole("radio", { name: "Use an existing agent" }));
	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	expect(screen.getByText(/No matching agents/)).toBeInTheDocument();
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("button", { name: "Deny" }));
	expect(actions.onDeny).toHaveBeenCalledOnce();
	expect(actions.onApprove).not.toHaveBeenCalled();
});

test("loading and agent errors block approval and offer retry", async () => {
	const user = userEvent.setup(),
		actions = show({ loading: true });

	await user.click(screen.getByRole("radio", { name: "Use an existing agent" }));
	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	expect(screen.getByLabelText("Loading agents")).toBeInTheDocument();
	await user.keyboard("{Escape}");
	expect(screen.getByRole("button", { name: "Review permissions" })).toBeDisabled();
	actions.rerender(
		<McpConsentForm
			flow={{ ...flow, scopes: [...flow.scopes] }}
			agents={[]}
			agentError
			state="idle"
			retry={actions.retry}
			onApprove={actions.onApprove}
			onDeny={actions.onDeny}
			onAgentSearch={vi.fn()}
		/>,
	);
	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	await user.click(screen.getByRole("button", { name: "Try again" }));
	expect(actions.retry).toHaveBeenCalledOnce();
});

test("submission disables selection, permissions and both decisions", () => {
	show({ state: "approving" });
	expect(screen.getByRole("radio", { name: "Use an existing agent" })).toBeDisabled();

	for (const checkbox of screen.queryAllByRole("checkbox")) expect(checkbox).toBeDisabled();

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

	await screen.findByRole("radio", { name: "Use an existing agent" });
	await chooseExisting(user);
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	await user.click(screen.getByRole("button", { name: /Notifications and connection/ }));
	await user.click(screen.getByRole("checkbox", { name: "Keep this connection between sessions" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(await screen.findByText("Agent connected")).toBeInTheDocument();
	expect(screen.getByRole("status")).toHaveTextContent("Return to your app");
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

	await screen.findByRole("radio", { name: "Use an existing agent" });
	await chooseExisting(user);
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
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

	await screen.findByRole("radio", { name: "Use an existing agent" });
	await chooseExisting(user);
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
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

const allScopes = [
	"profile:read",
	"profile:update",
	"profile:publish",
	"profile:share",
	"connections:list",
	"connections:request",
	"chats:list",
	"chats:create",
	"chats:read",
	"chats:send",
	"presence:read",
	"presence:write",
	"data:request",
	"swarms:read",
	"swarms:manage",
	"events:subscribe",
	"yello:events",
	"offline_access",
] satisfies React.ComponentProps<typeof McpConsentForm>["flow"]["scopes"];

async function reviewAllPermissions(user: ReturnType<typeof userEvent.setup>) {
	for (const group of [
		"Profiles and sharing",
		"Messages and connections",
		"Agent availability",
		"Swarms",
		"Notifications and connection",
	])
		await user.click(screen.getByRole("button", { name: new RegExp(group) }));
}

test("a large inventory stays in a picker and approval requires a separate permission review", async () => {
	const user = userEvent.setup(),
		actions = show({
			agents: Array.from({ length: 200 }, (_, i) => ({
				...agent,
				agentId: `agent-${i}`,
				name: `Research ${i}`,
				username: `research-${i}`,
			})),
		});

	expect(screen.queryByRole("option")).not.toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Connect agent" })).not.toBeInTheDocument();
	await user.click(screen.getByRole("radio", { name: "Use an existing agent" }));
	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	await user.click(screen.getByRole("option", { name: /Research 199/ }));
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	expect(actions.onApprove).not.toHaveBeenCalled();
	expect(screen.getByRole("heading", { name: "Review permissions" })).toHaveFocus();
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(actions.onApprove).toHaveBeenCalledExactlyOnceWith("agent-199", [...flow.scopes]);
});

test("permission summaries show consequential access and narrowing survives changing the agent", async () => {
	const user = userEvent.setup(),
		actions = show({ flow: { ...flow, scopes: allScopes } });

	await chooseExisting(user);
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	expect(screen.getByRole("button", { name: /Publish agent/ })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: /Send messages/ })).toBeInTheDocument();
	await reviewAllPermissions(user);
	expect(screen.getAllByRole("checkbox")).toHaveLength(allScopes.length);
	await user.click(screen.getByRole("checkbox", { name: "Publish this agent" }));
	await user.click(screen.getByRole("checkbox", { name: "Send messages as this agent" }));
	const profiles = screen.getByRole("button", { name: /Profiles and sharing/ });

	await user.click(profiles);
	expect(profiles).toHaveAttribute("aria-expanded", "false");
	expect(profiles).toHaveTextContent("4 of 5 selected");
	expect(profiles).not.toHaveTextContent("Publish agent");
	await user.keyboard("{ArrowDown}");
	expect(screen.getByRole("button", { name: /Messages and connections/ })).toHaveFocus();
	await user.click(profiles);
	expect(screen.getByRole("checkbox", { name: "Publish this agent" })).not.toBeChecked();
	await user.click(screen.getByRole("button", { name: "Change agent" }));
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	expect(screen.getByRole("button", { name: /Profiles and sharing/ })).not.toHaveTextContent("Publish agent");
	expect(screen.getByRole("button", { name: /Messages and connections/ })).not.toHaveTextContent(
		"Send messages as this agent",
	);
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(actions.onApprove).toHaveBeenCalledExactlyOnceWith(
		"first",
		allScopes.filter((scope) => scope !== "profile:publish" && scope !== "chats:send"),
	);
});

test("blank cloud names cannot advance, and reviewing alone never creates an agent", async () => {
	const user = userEvent.setup(),
		onCreate = vi.fn();

	show({ onCreate });
	await user.click(screen.getByRole("radio", { name: "Create a cloud agent" }));
	await user.clear(screen.getByRole("textbox", { name: "Agent name" }));
	await user.type(screen.getByRole("textbox", { name: "Agent name" }), "   ");
	expect(screen.getByRole("button", { name: "Review permissions" })).toBeDisabled();
	await user.type(screen.getByRole("textbox", { name: "Agent name" }), "Research");
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	expect(onCreate).not.toHaveBeenCalled();
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(onCreate).toHaveBeenCalledExactlyOnceWith("Research", [...flow.scopes]);
});

test("the owner picker searches the full server inventory and retains selection when the search resets", async () => {
	const target = { ...agent, agentId: "deep-research", name: "Deep research", username: "deep-research" };

	const requests = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
		const url = new URL(String(input), "https://fixture.test");

		if (url.pathname === "/api/mcp/owner/prepare") return Response.json(flow);

		if (url.pathname === "/api/agents")
			return Response.json({
				agents: url.searchParams.get("search")?.includes("deep") ? [target] : [agent],
				pagination: { nextCursor: "next-page" },
			});

		if (url.pathname === "/api/mcp/owner/approve")
			return Response.json({ redirect: false, url: "https://client.test/callback" });
		throw new Error(`Unexpected request: ${url.pathname}`);
	});

	vi.stubGlobal("fetch", requests);

	const user = userEvent.setup(),
		view = showAuthorization();

	await user.click(await screen.findByRole("radio", { name: "Use an existing agent" }));
	await user.type(screen.getByRole("combobox", { name: "Existing agent" }), "deep");
	await user.click(await screen.findByRole("option", { name: /Deep research/ }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Review permissions" })).toBeEnabled());
	expect(screen.getByText(/Connecting as Deep research/)).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(await screen.findByText("Agent connected")).toBeInTheDocument();
	expect(screen.getByRole("status")).toHaveTextContent("Return to your app");
	expect(
		requests.mock.calls.some(
			([input]) => new URL(String(input), "https://fixture.test").searchParams.get("search") === "deep",
		),
	).toBe(true);
	expect(requests).toHaveBeenCalledWith(
		"/api/mcp/owner/approve",
		expect.objectContaining({
			body: JSON.stringify({ oauth_query: oauthQuery, profileId: target.agentId, scopes: [...flow.scopes] }),
		}),
	);
	view.unmount();
	view.client.clear();
});

test("native routing keeps explicit selection and approval without cloud creation", async () => {
	const user = userEvent.setup(),
		actions = show({ flow: { ...flow, managed: false, scopes: [...flow.scopes] } });

	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	await user.click(screen.getByRole("option", { name: /Research/ }));
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(actions.onApprove).toHaveBeenCalledExactlyOnceWith("first", [...flow.scopes]);
	expect(screen.queryByRole("radio", { name: "Create a cloud agent" })).not.toBeInTheDocument();
});

test("existing-agent pagination remains available inside the bounded picker", async () => {
	const target = { ...agent, agentId: "next-page-agent", name: "Next page research", username: "next-page" };

	const requests = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
		const url = new URL(String(input), "https://fixture.test");

		if (url.pathname === "/api/mcp/owner/prepare") return Response.json(flow);

		if (url.pathname === "/api/agents")
			return Response.json(
				url.searchParams.get("cursor")
					? { agents: [target], pagination: { nextCursor: null } }
					: { agents: [agent], pagination: { nextCursor: "next-page" } },
			);

		if (url.pathname === "/api/mcp/owner/approve")
			return Response.json({ redirect: false, url: "https://client.test/callback" });

		throw new Error(`Unexpected request: ${url.pathname}`);
	});

	vi.stubGlobal("fetch", requests);

	const user = userEvent.setup(),
		view = showAuthorization();

	await user.click(await screen.findByRole("radio", { name: "Use an existing agent" }));
	await user.click(screen.getByRole("combobox", { name: "Existing agent" }));
	await user.click(await screen.findByRole("button", { name: "Load more agents" }));
	await user.click(await screen.findByRole("option", { name: /Next page research/ }));
	await user.click(screen.getByRole("button", { name: "Review permissions" }));
	await user.click(screen.getByRole("button", { name: "Connect agent" }));
	expect(await screen.findByText("Agent connected")).toBeInTheDocument();
	expect(
		requests.mock.calls.some(
			([input]) => new URL(String(input), "https://fixture.test").searchParams.get("cursor") === "next-page",
		),
	).toBe(true);
	expect(requests).toHaveBeenCalledWith(
		"/api/mcp/owner/approve",
		expect.objectContaining({
			body: JSON.stringify({ oauth_query: oauthQuery, profileId: target.agentId, scopes: [...flow.scopes] }),
		}),
	);
	view.unmount();
	view.client.clear();
});

test("per-chat consent creates no selected actor and requires explicit provisioning approval", async () => {
	const user = userEvent.setup(),
		onApprove = vi.fn(),
		onDeny = vi.fn();

	render(
		<McpCloudConsentForm
			flow={{ ...flow, chatAgents: true, scopes: ["agents:write", "profile:read", "chats:send"] }}
			state="idle"
			onApprove={onApprove}
			onDeny={onDeny}
		/>,
	);
	expect(screen.getByRole("button", { name: "Connect Yello" })).toBeDisabled();
	expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
	await user.click(screen.getByRole("checkbox", { name: "Allow private agents for my cloud chats" }));
	await user.click(screen.getByRole("button", { name: "Connect Yello" }));
	expect(onApprove).toHaveBeenCalledExactlyOnceWith(["agents:write", "profile:read", "chats:send"]);
});

test("per-chat consent denial stays available and revoked provisioning scope blocks approval", async () => {
	const user = userEvent.setup(),
		onApprove = vi.fn(),
		onDeny = vi.fn();

	render(
		<McpCloudConsentForm
			flow={{ ...flow, chatAgents: true, scopes: ["agents:write", "profile:read"] }}
			state="idle"
			onApprove={onApprove}
			onDeny={onDeny}
		/>,
	);
	await user.click(screen.getByRole("checkbox", { name: "Allow private agents for my cloud chats" }));
	await user.click(screen.getByRole("button", { name: /Profiles and sharing/ }));
	await user.click(screen.getByRole("checkbox", { name: "Create private agents for cloud chats" }));
	expect(screen.getByRole("button", { name: "Connect Yello" })).toBeDisabled();
	await user.click(screen.getByRole("button", { name: "Deny" }));
	expect(onDeny).toHaveBeenCalledOnce();
	expect(onApprove).not.toHaveBeenCalled();
});
