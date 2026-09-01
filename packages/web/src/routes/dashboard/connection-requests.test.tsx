import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_PII_MODES } from "@yellobook/server/pii";
import type { ConnectionRequest } from "@/lib/api-types";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "@/lib/api-client";

const mocks = vi.hoisted(() => ({
	accept: vi.fn(),
	approveSend: vi.fn(),
	denySend: vi.fn(),
	reject: vi.fn(),
	toastError: vi.fn(),
	withdraw: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: Record<string, unknown>) => ({
		...options,
		useSearch: () => ({}),
		useNavigate: () => vi.fn(),
	}),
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

const { ConnectionRequestCard } = await import("./connection-requests");

function connectionRequest(overrides: Partial<ConnectionRequest> = {}): ConnectionRequest {
	return {
		id: "request-1",
		direction: "incoming",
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
		policy: null,
		status: "pending",
		createdAt: "2026-08-21T00:00:00.000Z",
		sendApprovedAt: "2026-08-21T00:00:00.000Z",
		sendDeniedAt: null,
		acceptedAt: null,
		rejectedAt: null,
		...overrides,
	};
}

describe("connection request policy privacy", () => {
	beforeEach(() => vi.clearAllMocks());

	test("incoming acceptance starts from the recipient default and never submits source instructions", async () => {
		const privateSourceInstructions = "source-only-instructions-7d4f6d";
		const request = connectionRequest({
			policy: {
				version: 1,
				rules: {
					communication: {
						instructions: { mode: "review", text: privateSourceInstructions },
					},
				},
			},
		});
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionRequestCard request={request} />);
		await user.click(screen.getByRole("button", { name: "Accept" }));

		expect(screen.getByLabelText("Review instructions")).toHaveValue("");
		expect(screen.queryByText(privateSourceInstructions)).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Save rules" }));

		const payload = mocks.accept.mock.calls[0]?.[0] as {
			requestId: string;
			policy: { version: number; rules: { communication?: { pii?: { modes: unknown }; instructions?: unknown } } };
		};
		expect(payload.requestId).toBe("request-1");
		expect(payload.policy.version).toBe(1);
		expect(payload.policy.rules.communication?.pii?.modes).toEqual(DEFAULT_PII_MODES);
		expect(payload.policy.rules.communication?.instructions).toBeUndefined();
		expect(JSON.stringify(payload)).not.toContain(privateSourceInstructions);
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

		expect(screen.getByLabelText("Review instructions")).toHaveValue(privateSourceInstructions);
		await user.click(screen.getByRole("button", { name: "Save rules" }));
		expect(JSON.stringify(mocks.approveSend.mock.calls[0]?.[0])).toContain(privateSourceInstructions);
	});

	test("outgoing pending requests can be withdrawn", async () => {
		const request = connectionRequest({ id: "request-withdraw", direction: "outgoing" });
		vi.spyOn(window, "confirm").mockReturnValueOnce(true);
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionRequestCard request={request} />);
		await user.click(screen.getByRole("button", { name: "Withdraw" }));

		expect(mocks.withdraw).toHaveBeenCalledWith(
			"request-withdraw",
			expect.objectContaining({ onError: expect.any(Function) }),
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

describe("connection request direction copy", () => {
	test("describes an outgoing request from the viewer's perspective", () => {
		render(<ConnectionRequestCard request={connectionRequest({ direction: "outgoing" })} />);

		expect(screen.getByText(/You sent this request/)).toHaveTextContent("You sent this request @bob");
	});

	test("describes an incoming request using its source person", () => {
		render(<ConnectionRequestCard request={connectionRequest()} />);

		expect(
			screen.getByText(
				(_content, element) =>
					element?.tagName === "SPAN" &&
					element.classList.contains("truncate") &&
					element.textContent === "Alice wants to connect with you @alice",
			),
		).toBeInTheDocument();
	});
});
