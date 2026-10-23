import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_PII_MODES } from "@yellobook/privacy/policy";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ConnectionPolicyAction } from "@/components/connections/connection-policy-dialog";
import { ApiError } from "@/lib/api-client";
import type { ConnectionRequest } from "@/lib/api-types";

const mocks = vi.hoisted(() => ({
	accept: vi.fn(),
	approveSend: vi.fn(),
	denySend: vi.fn(),
	reject: vi.fn(),
	toastError: vi.fn(),
	withdraw: vi.fn(),
	redirect: vi.fn((options: unknown) => options),
	routeOptions: undefined as
		| {
				beforeLoad: (context: { search: { tab?: "incoming" | "outgoing" } }) => never;
				validateSearch: (search: Record<string, unknown>) => { tab?: "incoming" | "outgoing" };
		  }
		| undefined,
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: Record<string, unknown>) => {
		mocks.routeOptions = options as typeof mocks.routeOptions;

		return { ...options, useSearch: () => ({}), useNavigate: () => vi.fn() };
	},
	redirect: mocks.redirect,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: null }) },
}));

vi.mock("@/lib/queries", () => ({
	useAcceptConnectionRequest: () => ({ mutate: mocks.accept, isPending: false }),
	useApproveConnectionRequestSend: () => ({ mutate: mocks.approveSend, isPending: false }),
	useConnectionRequests: () => ({ data: [], isPending: false, isError: false }),
	useDenyConnectionRequestSend: () => ({ mutate: mocks.denySend, isPending: false }),
	useRejectConnectionRequest: () => ({ mutate: mocks.reject, isPending: false }),
	useWithdrawConnectionRequest: () => ({ mutate: mocks.withdraw, isPending: false }),
}));

const { ConnectionRequestCard } = await import("@/components/connections/connection-request-card");

await import("./connection-requests");

const legacyRoute = mocks.routeOptions;

if (!legacyRoute) throw new Error("Legacy connection requests route was not registered");

describe("legacy connection request links", () => {
	test.each([
		[{}, "incoming"],
		[{ tab: "incoming" }, "incoming"],
		[{ tab: "outgoing" }, "outgoing"],
	])("opens request history on the supported tab for %o", (rawSearch, requests) => {
		const search = legacyRoute.validateSearch(rawSearch);
		expect(() => legacyRoute.beforeLoad({ search })).toThrow();
		expect(mocks.redirect).toHaveBeenLastCalledWith({
			to: "/dashboard/connections",
			search: { modal: "requests", tab: requests },
		});
	});
});

function connectionRequest(overrides: Partial<ConnectionRequest> = {}): ConnectionRequest {
	const base = {
		id: "request-1",
		fromUserId: "00000000-0000-4000-8000-000000000001",
		toUserId: "00000000-0000-4000-8000-000000000002",
		proposedByAgentId: null,
		fromUser: {
			id: "00000000-0000-4000-8000-000000000001",
			username: "alice",
			name: "Alice",
			image: null,
		},
		toUser: {
			id: "00000000-0000-4000-8000-000000000002",
			username: "bob",
			name: "Bob",
			image: null,
		},
		proposedByAgent: null,
		reason: null,
		status: "pending",
		createdAt: "2026-08-21T00:00:00.000Z",
		sendApprovedAt: "2026-08-21T00:00:00.000Z",
		sendDeniedAt: null,
		acceptedAt: null,
		rejectedAt: null,
	};

	if (overrides.direction === "outgoing") {
		return {
			...base,
			direction: "outgoing",
			policy: null,
			...overrides,
		} as ConnectionRequest;
	}

	return {
		...base,
		direction: "incoming",
		...overrides,
	} as ConnectionRequest;
}

function ResponsiveRequestHarness({ layout }: { layout: "desktop" | "mobile" }) {
	const [policyAction, setPolicyAction] = useState<ConnectionPolicyAction | null>(null);

	return (
		<ConnectionRequestCard
			key={layout}
			onPolicyActionChange={setPolicyAction}
			policyAction={policyAction}
			request={connectionRequest()}
		/>
	);
}

describe("connection request policy privacy", () => {
	beforeEach(() => vi.clearAllMocks());

	test("accepting applies the recipient's default rules without a policy", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionRequestCard request={connectionRequest()} />);
		await user.click(screen.getByRole("button", { name: "Accept" }));

		expect(screen.queryByRole("dialog", { name: "Review connection rules" })).not.toBeInTheDocument();
		expect(mocks.accept.mock.calls[0]?.[0]).toEqual({ requestId: "request-1" });
	});

	test("reviewing rules before accepting starts from the recipient default", async () => {
		const request = connectionRequest();
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionRequestCard request={request} />);
		await user.click(screen.getByRole("button", { name: "Review rules" }));

		expect(screen.getByLabelText("Private policy note (optional)")).toHaveValue("");
		await user.click(screen.getByRole("button", { name: "Accept connection" }));

		const payload = mocks.accept.mock.calls[0]?.[0] as {
			requestId: string;
			policy: { version: number; rules: { communication?: { pii?: { modes: unknown }; instructions?: unknown } } };
		};

		expect(payload.requestId).toBe("request-1");
		expect(payload.policy.version).toBe(1);
		expect(payload.policy.rules.communication?.pii?.modes).toEqual(DEFAULT_PII_MODES);
		expect(payload.policy.rules.communication?.instructions).toBeUndefined();
	});

	test("outgoing send approval keeps the source owner's own policy", async () => {
		const privateSourceInstructions = "source-only-instructions-7d4f6d";

		const request = connectionRequest({
			id: "request-2",
			direction: "outgoing",
			status: "pending_send_approval",
			sendApprovedAt: null,
			proposedByAgentId: "00000000-0000-4000-8000-000000000003",
			proposedByAgent: {
				id: "00000000-0000-4000-8000-000000000003",
				name: "Scout",
				username: "scout",
			},
			policy: {
				version: 1,
				rules: {
					communication: {
						pii: { modes: DEFAULT_PII_MODES },
						instructions: { mode: "review", text: privateSourceInstructions },
					},
				},
			},
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionRequestCard request={request} />);
		await user.click(screen.getByRole("button", { name: "Approve send" }));

		expect(screen.getByLabelText("Private policy note (optional)")).toHaveValue(privateSourceInstructions);
		await user.click(screen.getByRole("button", { name: "Approve and send" }));
		expect(JSON.stringify(mocks.approveSend.mock.calls[0]?.[0])).toContain(privateSourceInstructions);
	});

	test("keeps the policy dialog open when the responsive detail layout remounts", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const view = render(<ResponsiveRequestHarness layout="desktop" />);

		await user.click(screen.getByRole("button", { name: "Review rules" }));
		expect(screen.getByRole("dialog", { name: "Review connection rules" })).toBeInTheDocument();

		view.rerender(<ResponsiveRequestHarness layout="mobile" />);
		expect(screen.getByRole("dialog", { name: "Review connection rules" })).toBeInTheDocument();
	});

	test("outgoing pending requests can be withdrawn", async () => {
		const request = connectionRequest({ id: "request-withdraw", direction: "outgoing" });
		const onCompleted = vi.fn();
		vi.spyOn(window, "confirm").mockReturnValueOnce(true);
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionRequestCard onCompleted={onCompleted} request={request} />);
		await user.click(screen.getByRole("button", { name: "Withdraw" }));

		expect(mocks.withdraw).toHaveBeenCalledWith(
			"request-withdraw",
			expect.objectContaining({ onError: expect.any(Function), onSuccess: onCompleted }),
		);
	});

	test("concurrent action failures show refresh messaging", async () => {
		const request = connectionRequest({ id: "request-conflict" });
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionRequestCard request={request} />);
		await user.click(screen.getByRole("button", { name: "Reject" }));
		const options = mocks.reject.mock.calls[0]?.[1] as { onError: (error: unknown) => void };
		options.onError(new ApiError("Connection request already handled", 409));

		expect(mocks.toastError).toHaveBeenCalledWith(
			"This connection request was already updated",
			expect.objectContaining({ description: expect.stringContaining("Refreshing") }),
		);
	});
});

describe("connection request hierarchy", () => {
	test("grounds an outgoing request in the recipient's profile", () => {
		render(<ConnectionRequestCard request={connectionRequest({ direction: "outgoing" })} />);

		expect(screen.getByRole("heading", { level: 1, name: "Bob" })).toBeInTheDocument();
		expect(screen.getByText("@bob")).toBeInTheDocument();
		expect(screen.getByText("Awaiting their response")).toBeInTheDocument();
		expect(screen.getByText(/^Sent /)).toBeInTheDocument();
		expect(screen.queryByText("Awaiting response")).not.toBeInTheDocument();
		expect(screen.getByText("Agents hidden until connected")).toBeInTheDocument();
	});

	test("grounds an incoming request in the sender's profile", () => {
		render(<ConnectionRequestCard request={connectionRequest()} />);

		expect(screen.getByRole("heading", { level: 1, name: "Alice" })).toBeInTheDocument();
		expect(screen.getByText("@alice")).toBeInTheDocument();
		expect(screen.getByText("Wants to connect with you")).toBeInTheDocument();
		expect(screen.getByText(/^Received /)).toBeInTheDocument();
		expect(screen.queryByText("Action needed")).not.toBeInTheDocument();
		expect(screen.getByText("Agents hidden until connected")).toBeInTheDocument();
	});

	test("shows a trimmed multiline public bio in the profile identity hierarchy", () => {
		render(
			<ConnectionRequestCard
				profileBio={"  Builds dependable tools.\nWith extraordinarilylongidentifiers.  "}
				request={connectionRequest()}
			/>,
		);

		const bio = screen.getByText(/Builds dependable tools/);
		expect(bio).toHaveTextContent("Builds dependable tools. With extraordinarilylongidentifiers.");
		expect(bio).toHaveClass("whitespace-pre-wrap", "break-words");
		expect(screen.getByText("@alice").nextElementSibling).toBe(bio);
	});

	test("does not render a blank public bio", () => {
		render(<ConnectionRequestCard profileBio={" \n\t "} request={connectionRequest()} />);

		expect(screen.getByText("@alice").nextElementSibling).toBeNull();
	});

	test("does not describe accepted request history as disconnected", () => {
		render(
			<ConnectionRequestCard
				request={connectionRequest({
					status: "accepted",
					acceptedAt: "2026-08-22T00:00:00.000Z",
				})}
			/>,
		);

		expect(screen.getByText("Agents available from Connections")).toBeInTheDocument();
		expect(
			screen.getByText("Open this person from Connections to see the agents they share with you."),
		).toBeInTheDocument();
		expect(screen.queryByText("Agents hidden until connected")).not.toBeInTheDocument();
	});

	test("surfaces agents already visible through the person's public profile", () => {
		render(
			<ConnectionRequestCard
				request={connectionRequest({ direction: "outgoing" })}
				visibleAgents={[
					{
						agentId: "agent-1",
						name: "Research assistant",
						username: "research",
						description: "Finds and summarizes primary sources.",
						image: null,
						kind: "persistent",
						lastActiveAt: null,
						visibility: "organization",
						organizationId: "organization-1",
					},
				]}
			/>,
		);

		expect(screen.getByText("Research assistant")).toBeInTheDocument();
		expect(screen.getByText("Finds and summarizes primary sources.")).toBeInTheDocument();
		expect(screen.getByText("research")).toBeInTheDocument();
		expect(screen.queryByText("Agents hidden until connected")).not.toBeInTheDocument();
	});

	test("distinguishes a failed profile lookup from hidden agents", async () => {
		const user = userEvent.setup();
		const retry = vi.fn();
		render(
			<ConnectionRequestCard
				onRetryProfile={retry}
				profileError
				request={connectionRequest({ direction: "outgoing" })}
			/>,
		);

		expect(screen.getByText("Agents could not be loaded")).toBeInTheDocument();
		expect(screen.queryByText("Agents hidden until connected")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(retry).toHaveBeenCalledOnce();
	});
});
