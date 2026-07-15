import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	type Chat,
	type ChatPermissions,
	PII_CATEGORIES,
	type PiiCategory,
	type PiiMode,
} from "@/components/agents/types";
import {
	ChatPermissionsBanner,
	ChatPermissionsButton,
	type ChatPermissionsController,
	ChatPermissionsDialog,
	ChatSenderSelector,
	useChatPermissionsController,
} from "@/components/chats/chat-permissions";
import { TooltipProvider } from "@/components/ui/tooltip";

// The tabs call mutation hooks from @/lib/queries directly; mock those so we can assert the exact
// approve/deny/revoke calls. useAgents/useChatPermissions are only used by the controller hook, which
// these tests bypass by passing a fabricated controller. authClient is only touched by that hook too.
const { agentsState, approveMutate, denyMutate, setPolicyMutate, revokeMutate } = vi.hoisted(() => ({
	agentsState: { data: [] as Array<{ userId: string; canManage?: boolean }> },
	approveMutate: vi.fn(),
	denyMutate: vi.fn(),
	setPolicyMutate: vi.fn(),
	revokeMutate: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
	useAgents: () => ({ data: agentsState.data }),
	useChatPermissions: () => ({ data: undefined }),
	useApprovePermissionRequest: () => ({ mutateAsync: approveMutate, isPending: false, variables: undefined }),
	useDenyPermissionRequest: () => ({ mutateAsync: denyMutate, isPending: false, variables: undefined }),
	useSetChatPolicy: () => ({ mutateAsync: setPolicyMutate, isPending: false }),
	useRevokeChatGrant: () => ({ mutateAsync: revokeMutate, isPending: false }),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useActiveOrganization: () => ({ data: undefined }) },
}));

const SENDER_ID = "user-sender";
const RECIPIENT_ID = "user-recipient";

const CHAT: Chat = {
	id: "chat-1",
	userAId: SENDER_ID,
	userBId: RECIPIENT_ID,
	createdAt: "2026-06-01T00:00:00.000Z",
	userAName: "Mailbot",
	userAImage: null,
	userAUsername: "mailbot",
	userBName: "Acme Concierge",
	userBImage: null,
	userBUsername: "concierge",
};

const REDACT_ALL_MODES = Object.fromEntries(PII_CATEGORIES.map((category) => [category, "redact"])) as Record<
	PiiCategory,
	PiiMode
>;

const PERMISSIONS: ChatPermissions = {
	chatId: CHAT.id,
	senderUserId: SENDER_ID,
	recipientUserId: RECIPIENT_ID,
	modes: {
		...REDACT_ALL_MODES,
		email: "ask",
		credit_card: "deny",
	},
	policy: null,
	grants: [{ id: "grant-1", category: "email", valueHash: "abc123def4567890", createdAt: "2026-06-02T00:00:00.000Z" }],
	requests: [
		{
			id: "req-1",
			kind: "pii",
			category: "email",
			preview: "t***@example.com",
			context: "Need to CC the client on the thread.",
			status: "pending",
			createdAt: "2026-06-30T00:00:00.000Z",
			decidedAt: null,
			expiresAt: "2026-07-02T00:00:00.000Z",
		},
	],
};

function makeController(overrides: Partial<ChatPermissionsController> = {}): ChatPermissionsController {
	return {
		chat: CHAT,
		available: true,
		candidates: [SENDER_ID],
		senderUserId: SENDER_ID,
		setSenderUserId: vi.fn(),
		senderLocked: false,
		requiredSenderIsInvalid: false,
		isAdmin: true,
		canView: true,
		permissions: PERMISSIONS,
		pendingCount: 1,
		open: true,
		setOpen: vi.fn(),
		...overrides,
	};
}

afterEach(() => {
	agentsState.data = [];
	approveMutate.mockReset();
	denyMutate.mockReset();
	setPolicyMutate.mockReset();
	revokeMutate.mockReset();
});

describe("useChatPermissionsController", () => {
	test("requires an explicit sender when the owner manages both chat participants", () => {
		agentsState.data = [{ userId: SENDER_ID }, { userId: RECIPIENT_ID }];

		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "human-owner",
			}),
		);

		expect(result.current.candidates).toEqual([SENDER_ID, RECIPIENT_ID]);
		expect(result.current.senderUserId).toBeNull();
		expect(result.current.canView).toBe(false);
	});

	test("restores parent-persisted sender selections while switching chats", () => {
		const thirdAgentId = "user-third";
		agentsState.data = [{ userId: SENDER_ID }, { userId: RECIPIENT_ID }, { userId: thirdAgentId }];
		const secondChat = { ...CHAT, id: "chat-2", userAId: RECIPIENT_ID, userBId: thirdAgentId };
		const props: { chat: Chat; selectedSenderUserId: string | null } = {
			chat: CHAT,
			selectedSenderUserId: null,
		};
		const { rerender, result } = renderHook(
			({ chat, selectedSenderUserId }) =>
				useChatPermissionsController({ chat, currentUserId: "human-owner", selectedSenderUserId }),
			{ initialProps: props },
		);

		rerender({ chat: CHAT, selectedSenderUserId: RECIPIENT_ID });
		expect(result.current.senderUserId).toBe(RECIPIENT_ID);

		rerender({ chat: secondChat, selectedSenderUserId: null });
		expect(result.current.senderUserId).toBeNull();
		rerender({ chat: secondChat, selectedSenderUserId: thirdAgentId });
		expect(result.current.senderUserId).toBe(thirdAgentId);

		rerender({ chat: CHAT, selectedSenderUserId: RECIPIENT_ID });
		expect(result.current.senderUserId).toBe(RECIPIENT_ID);
	});

	test("locks the sender to the managed agent selected when the chat was opened", () => {
		agentsState.data = [{ userId: SENDER_ID }, { userId: RECIPIENT_ID }];

		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "human-owner",
				requiredSenderUserId: RECIPIENT_ID,
			}),
		);

		expect(result.current.candidates).toEqual([SENDER_ID, RECIPIENT_ID]);
		expect(result.current.senderUserId).toBe(RECIPIENT_ID);
		expect(result.current.senderLocked).toBe(true);
	});

	test("does not fall back when the required managed sender is unavailable", () => {
		agentsState.data = [{ userId: SENDER_ID }];

		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "human-owner",
				requiredSenderUserId: RECIPIENT_ID,
			}),
		);

		expect(result.current.senderUserId).toBeNull();
		expect(result.current.senderLocked).toBe(false);
		expect(result.current.requiredSenderIsInvalid).toBe(true);
	});

	test("fails closed for an ambiguous same-owner deep link", () => {
		agentsState.data = [{ userId: SENDER_ID }, { userId: RECIPIENT_ID }];

		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "human-owner",
			}),
		);

		expect(result.current.candidates).toEqual([SENDER_ID, RECIPIENT_ID]);
		expect(result.current.senderUserId).toBeNull();
		expect(result.current.senderLocked).toBe(false);
	});

	test("persists the only valid sender for an unambiguous deep link", () => {
		agentsState.data = [{ userId: SENDER_ID }];
		const onSenderUserIdChange = vi.fn();

		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "human-owner",
				onSenderUserIdChange,
			}),
		);

		expect(result.current.senderUserId).toBe(SENDER_ID);
		expect(onSenderUserIdChange).toHaveBeenCalledWith(SENDER_ID);
	});

	test("persists an explicit ambiguous sender through the route callback", () => {
		agentsState.data = [{ userId: SENDER_ID }, { userId: RECIPIENT_ID }];
		const onSenderUserIdChange = vi.fn();
		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "human-owner",
				onSenderUserIdChange,
			}),
		);

		act(() => result.current.setSenderUserId(RECIPIENT_ID));

		expect(result.current.senderUserId).toBe(RECIPIENT_ID);
		expect(onSenderUserIdChange).toHaveBeenCalledWith(RECIPIENT_ID);
	});
});

describe("ChatSenderSelector", () => {
	test("surfaces the ambiguous sender choice in the main chat UI", async () => {
		const setSenderUserId = vi.fn();
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<ChatSenderSelector
				controller={makeController({
					candidates: [SENDER_ID, RECIPIENT_ID],
					senderUserId: null,
					setSenderUserId,
				})}
			/>,
		);

		expect(screen.getByText("Choose a sender to write messages.")).toBeInTheDocument();
		await user.click(screen.getByRole("combobox", { name: "Send as" }));
		await user.click(screen.getByRole("option", { name: "Acme Concierge" }));
		expect(setSenderUserId).toHaveBeenCalledWith(RECIPIENT_ID);
	});
});

describe("ChatPermissionsButton", () => {
	test("badges the pending count and opens the dialog on click", async () => {
		const controller = makeController();
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<TooltipProvider>
				<ChatPermissionsButton controller={controller} />
			</TooltipProvider>,
		);

		const button = screen.getByRole("button", { name: /sharing permissions/i });
		expect(within(button).getByText("1")).toBeInTheDocument();

		await user.click(button);
		expect(controller.setOpen).toHaveBeenCalledWith(true);
	});

	test("renders nothing when no sender is manageable", () => {
		const { container } = render(<ChatPermissionsButton controller={makeController({ available: false })} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("ChatPermissionsBanner", () => {
	test("prompts review and opens the dialog", async () => {
		const controller = makeController();
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(<ChatPermissionsBanner controller={controller} />);

		expect(screen.getByText(/1 sharing request needs your review/i)).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: /review/i }));
		expect(controller.setOpen).toHaveBeenCalledWith(true);
	});

	test("stays hidden when there is nothing pending", () => {
		const { container } = render(<ChatPermissionsBanner controller={makeController({ pendingCount: 0 })} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("ChatPermissionsDialog", () => {
	test("shows the pending request with masked preview and context", () => {
		render(<ChatPermissionsDialog controller={makeController()} />);

		expect(screen.getByText("t***@example.com")).toBeInTheDocument();
		expect(screen.getByText("Need to CC the client on the thread.")).toBeInTheDocument();
	});

	test("approve and deny call the matching mutations with the request id", async () => {
		approveMutate.mockResolvedValue({ approved: true, grantId: "grant-x" });
		denyMutate.mockResolvedValue({ denied: true });
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(<ChatPermissionsDialog controller={makeController()} />);

		await user.click(screen.getByRole("button", { name: /approve/i }));
		await waitFor(() => expect(approveMutate).toHaveBeenCalledWith("req-1"));

		await user.click(screen.getByRole("button", { name: /deny/i }));
		await waitFor(() => expect(denyMutate).toHaveBeenCalledWith("req-1"));
	});

	test("hides decide actions for non-admins", () => {
		render(<ChatPermissionsDialog controller={makeController({ isAdmin: false })} />);

		expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
		expect(screen.getByText(/only the account owner can decide/i)).toBeInTheDocument();
	});

	test("revoking a grant confirms then calls revoke", async () => {
		revokeMutate.mockResolvedValue({ id: "grant-1", revoked: true });
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(<ChatPermissionsDialog controller={makeController()} />);

		await user.click(screen.getByRole("tab", { name: /grants/i }));
		expect(screen.getByText(/abc123def456/)).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /revoke grant/i }));
		const confirm = await screen.findByRole("alertdialog");
		await user.click(within(confirm).getByRole("button", { name: "Revoke" }));

		await waitFor(() => expect(revokeMutate).toHaveBeenCalledWith("grant-1"));
	});

	test("policy tab lists categories and gates Save until dirty", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(<ChatPermissionsDialog controller={makeController()} />);

		await user.click(screen.getByRole("tab", { name: /policy/i }));
		expect(screen.getByText("Email")).toBeInTheDocument();
		expect(screen.getByText("Credit card")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /save policy/i })).toBeDisabled();
	});

	test("policy tab hides ask and deny modes for model-only categories", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(<ChatPermissionsDialog controller={makeController()} />);

		await user.click(screen.getByRole("tab", { name: /policy/i }));
		await user.click(screen.getByRole("combobox", { name: /person mode/i }));

		expect(screen.getByRole("option", { name: "Allow" })).toBeInTheDocument();
		expect(screen.getByRole("option", { name: "Redact" })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "Ask each time" })).not.toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "Never share" })).not.toBeInTheDocument();

		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("combobox", { name: /email mode/i }));

		expect(screen.getByRole("option", { name: "Ask each time" })).toBeInTheDocument();
		expect(screen.getByRole("option", { name: "Never share" })).toBeInTheDocument();
	});
});
