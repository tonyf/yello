import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	type Chat,
	type ChatPermissionRequest,
	type ChatPolicyModes,
	type ChatShareGrant,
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
import { ApiError } from "@/lib/api-client";

// Keep the live inventory independently controllable so ownership cannot accidentally depend on it.
// Mock policy reads and mutations to exercise sender resolution and tab interactions in isolation.
const { agentsState, grantsState, approveMutate, denyMutate, setPolicyMutate, revokeMutate } = vi.hoisted(() => ({
	agentsState: { data: [] as Array<{ agentId: string }> },
	grantsState: { error: null as Error | null },
	approveMutate: vi.fn(),
	denyMutate: vi.fn(),
	setPolicyMutate: vi.fn(),
	revokeMutate: vi.fn(),
}));

vi.mock("@/lib/queries", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/queries")>()),
	useOwnedAgents: () => ({ data: agentsState.data }),
	useChatPolicy: () => ({ data: undefined }),
	useChatPermissionRequests: () => ({ data: undefined }),
	useChatGrants: () => ({ data: undefined, error: grantsState.error }),
	useApprovePermissionRequest: () => ({ mutateAsync: approveMutate, isPending: false, variables: undefined }),
	useDenyPermissionRequest: () => ({ mutateAsync: denyMutate, isPending: false, variables: undefined }),
	useSetChatPolicy: () => ({ mutateAsync: setPolicyMutate, isPending: false }),
	useRevokeChatGrant: () => ({ mutateAsync: revokeMutate, isPending: false }),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: { user: { username: "alice" } } }) },
}));

const SENDER_ID = "user-sender";

const RECIPIENT_ID = "user-recipient";

const CHAT: Chat = {
	storage: null,
	id: "chat-1",
	agentAId: SENDER_ID,
	agentBId: RECIPIENT_ID,
	createdAt: "2026-06-01T00:00:00.000Z",
	agentA: {
		id: SENDER_ID,
		userId: "sender-owner",
		name: "Sender",
		username: "sender",
		image: null,
	},
	agentB: {
		id: RECIPIENT_ID,
		userId: "recipient-owner",
		name: "Recipient",
		username: "recipient",
		image: null,
	},
};

const SAME_OWNER_CHAT: Chat = {
	...CHAT,
	agentA: { ...CHAT.agentA, userId: "human-owner" },
	agentB: { ...CHAT.agentB, userId: "human-owner" },
};

const REDACT_ALL_MODES = Object.fromEntries(PII_CATEGORIES.map((category) => [category, "redact"])) as Record<
	PiiCategory,
	PiiMode
>;

const POLICY: ChatPolicyModes = {
	chatId: CHAT.id,
	senderAgentId: SENDER_ID,
	recipientAgentId: RECIPIENT_ID,
	policy: null,
	modes: {
		...REDACT_ALL_MODES,
		email: "ask",
		credit_card: "deny",
	},
};

const GRANTS: ChatShareGrant[] = [
	{
		id: "grant-1",
		fromAgentId: SENDER_ID,
		toAgentId: RECIPIENT_ID,
		category: "email",
		valueHash: "abc123def4567890",
		value: "tony@example.com",
		createdAt: "2026-06-02T00:00:00.000Z",
		revokedAt: null,
	},
];

const REQUESTS: ChatPermissionRequest[] = [
	{
		id: "req-1",
		chatId: "chat-1",
		fromAgentId: SENDER_ID,
		toAgentId: RECIPIENT_ID,
		category: "email",
		preview: "t***@example.com",
		context: "Need to CC the client on the thread.",
		status: "pending",
		createdAt: "2026-06-30T00:00:00.000Z",
		decidedAt: null,
		expiresAt: "2026-07-02T00:00:00.000Z",
	},
];

function makeController(overrides: Partial<ChatPermissionsController> = {}): ChatPermissionsController {
	return {
		chat: CHAT,
		currentUserId: "sender-owner",
		initialRulesOpen: false,
		available: true,
		candidates: [SENDER_ID],
		candidateNames: new Map([
			[SENDER_ID, "Personal Assistant"],
			[RECIPIENT_ID, "Acme Concierge"],
		]),
		senderAgentId: SENDER_ID,
		setSenderAgentId: vi.fn(),
		senderLocked: false,
		requiredSenderIsInvalid: false,
		isAdmin: true,
		canView: true,
		policy: POLICY,
		chatUnavailable: false,
		sharingEventsEnabled: true,
		loadError: null,
		isLoading: false,
		retry: vi.fn(),
		requests: REQUESTS,
		grants: GRANTS,
		pendingCount: 1,
		open: true,
		setOpen: vi.fn(),
		...overrides,
	};
}

afterEach(() => {
	agentsState.data = [];
	grantsState.error = null;
	approveMutate.mockReset();
	denyMutate.mockReset();
	setPolicyMutate.mockReset();
	revokeMutate.mockReset();
});

describe("useChatPermissionsController", () => {
	test.each([
		["sender-owner", SENDER_ID, "Sender"],
		["recipient-owner", RECIPIENT_ID, "Recipient"],
	])(
		"keeps sharing controls for %s when the runtime leaves the live inventory",
		async (currentUserId, senderId, name) => {
			const { result } = renderHook(() => useChatPermissionsController({ chat: CHAT, currentUserId }));

			expect(result.current.available).toBe(true);
			expect(result.current.canView).toBe(true);
			expect(result.current.candidates).toEqual([senderId]);
			expect(result.current.senderAgentId).toBe(senderId);
			expect(result.current.candidateNames.get(senderId)).toBe(name);
			render(
				<TooltipProvider>
					<ChatPermissionsButton controller={result.current} />
				</TooltipProvider>,
			);
			await userEvent.setup().click(screen.getByRole("button", { name: "Sharing permissions" }));
			expect(result.current.open).toBe(true);
		},
	);

	test.each([null, "unrelated-owner"])("does not infer ownership from a stale inventory for %s", (currentUserId) => {
		agentsState.data = [{ agentId: SENDER_ID }, { agentId: RECIPIENT_ID }];
		const { result } = renderHook(() => useChatPermissionsController({ chat: CHAT, currentUserId }));

		expect(result.current.available).toBe(false);
		expect(result.current.canView).toBe(false);
		expect(result.current.senderAgentId).toBeNull();
	});

	test("recognizes a deleted chat even after its revoked agents leave the inventory", () => {
		grantsState.error = new ApiError("Chat not found", 404);
		const { result } = renderHook(() => useChatPermissionsController({ chat: CHAT, currentUserId: "human-owner" }));
		expect(result.current.chatUnavailable).toBe(true);
		expect(result.current.canView).toBe(false);
	});
	test("requires an explicit sender when the owner manages both chat participants", () => {
		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: SAME_OWNER_CHAT,
				currentUserId: "human-owner",
			}),
		);

		expect(result.current.candidates).toEqual([SENDER_ID, RECIPIENT_ID]);
		expect(result.current.senderAgentId).toBeNull();
		expect(result.current.canView).toBe(false);
	});

	test("restores parent-persisted sender selections while switching chats", () => {
		const thirdAgentId = "user-third";

		const secondChat = {
			...SAME_OWNER_CHAT,
			id: "chat-2",
			agentAId: RECIPIENT_ID,
			agentBId: thirdAgentId,
			agentA: SAME_OWNER_CHAT.agentB,
			agentB: { ...SAME_OWNER_CHAT.agentB, id: thirdAgentId },
		};

		const props: { chat: Chat; selectedSenderAgentId: string | null } = {
			chat: SAME_OWNER_CHAT,
			selectedSenderAgentId: null,
		};

		const { rerender, result } = renderHook(
			({ chat, selectedSenderAgentId }) =>
				useChatPermissionsController({ chat, currentUserId: "human-owner", selectedSenderAgentId }),
			{ initialProps: props },
		);

		rerender({ chat: SAME_OWNER_CHAT, selectedSenderAgentId: RECIPIENT_ID });
		expect(result.current.senderAgentId).toBe(RECIPIENT_ID);

		rerender({ chat: secondChat, selectedSenderAgentId: null });
		expect(result.current.senderAgentId).toBeNull();
		rerender({ chat: secondChat, selectedSenderAgentId: thirdAgentId });
		expect(result.current.senderAgentId).toBe(thirdAgentId);

		rerender({ chat: SAME_OWNER_CHAT, selectedSenderAgentId: RECIPIENT_ID });
		expect(result.current.senderAgentId).toBe(RECIPIENT_ID);
	});

	test("locks the sender to the managed agent selected when the chat was opened", () => {
		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: SAME_OWNER_CHAT,
				currentUserId: "human-owner",
				requiredSenderAgentId: RECIPIENT_ID,
			}),
		);

		expect(result.current.candidates).toEqual([SENDER_ID, RECIPIENT_ID]);
		expect(result.current.senderAgentId).toBe(RECIPIENT_ID);
		expect(result.current.senderLocked).toBe(true);
	});

	test("does not fall back when the required sender belongs to someone else", () => {
		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "sender-owner",
				requiredSenderAgentId: RECIPIENT_ID,
			}),
		);

		expect(result.current.senderAgentId).toBeNull();
		expect(result.current.senderLocked).toBe(false);
		expect(result.current.requiredSenderIsInvalid).toBe(true);
	});

	test("fails closed for an ambiguous same-owner deep link", () => {
		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: SAME_OWNER_CHAT,
				currentUserId: "human-owner",
			}),
		);

		expect(result.current.candidates).toEqual([SENDER_ID, RECIPIENT_ID]);
		expect(result.current.senderAgentId).toBeNull();
		expect(result.current.senderLocked).toBe(false);
	});

	test("persists the only valid sender for an unambiguous deep link", () => {
		const onSenderAgentIdChange = vi.fn();

		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: CHAT,
				currentUserId: "sender-owner",
				onSenderAgentIdChange,
			}),
		);

		expect(result.current.senderAgentId).toBe(SENDER_ID);
		expect(onSenderAgentIdChange).toHaveBeenCalledWith(SENDER_ID);
	});

	test("persists an explicit ambiguous sender through the route callback", () => {
		const onSenderAgentIdChange = vi.fn();

		const { result } = renderHook(() =>
			useChatPermissionsController({
				chat: SAME_OWNER_CHAT,
				currentUserId: "human-owner",
				onSenderAgentIdChange,
			}),
		);

		act(() => result.current.setSenderAgentId(RECIPIENT_ID));

		expect(result.current.senderAgentId).toBe(RECIPIENT_ID);
		expect(onSenderAgentIdChange).toHaveBeenCalledWith(RECIPIENT_ID);
	});
});

describe("ChatSenderSelector", () => {
	test("surfaces the ambiguous sender choice in the main chat UI", async () => {
		const setSenderAgentId = vi.fn();
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<ChatSenderSelector
				controller={makeController({
					candidates: [SENDER_ID, RECIPIENT_ID],
					senderAgentId: null,
					setSenderAgentId,
				})}
			/>,
		);

		expect(screen.getByText("Choose a sender to write messages.")).toBeInTheDocument();
		await user.click(screen.getByRole("combobox", { name: "Send as" }));
		await user.click(screen.getByRole("option", { name: "Acme Concierge" }));
		expect(setSenderAgentId).toHaveBeenCalledWith(RECIPIENT_ID);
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
	test("shows an unavailable state without stale permissions or retries after revocation", () => {
		render(
			<ChatPermissionsDialog
				controller={makeController({
					chatUnavailable: true,
					available: false,
					canView: false,
					loadError: new ApiError("Chat not found", 404),
				})}
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent("This chat is no longer available");
		expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
		expect(screen.queryByRole("tab")).not.toBeInTheDocument();
		expect(screen.queryByText("t***@example.com")).not.toBeInTheDocument();
	});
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

	test("a pristine policy draft adopts newly fetched connection defaults", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const { rerender } = render(<ChatPermissionsDialog controller={makeController()} />);
		await user.click(screen.getByRole("tab", { name: /policy/i }));

		const refreshedPolicy = {
			...POLICY,
			modes: { ...POLICY.modes, email: "allow" as const },
		};

		rerender(<ChatPermissionsDialog controller={makeController({ policy: refreshedPolicy })} />);

		await waitFor(() => expect(screen.getByRole("combobox", { name: /email mode/i })).toHaveTextContent("Allow"));
		expect(screen.getByRole("button", { name: /save policy/i })).toBeDisabled();
	});

	test("a policy refetch preserves edited fields and refreshes untouched fields", async () => {
		setPolicyMutate.mockResolvedValue({});
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const { rerender } = render(<ChatPermissionsDialog controller={makeController()} />);
		await user.click(screen.getByRole("tab", { name: /policy/i }));
		await user.click(screen.getByRole("combobox", { name: /email mode/i }));
		await user.click(screen.getByRole("option", { name: "Allow" }));

		const refreshedPolicy = {
			...POLICY,
			modes: { ...POLICY.modes, email: "deny" as const, phone: "allow" as const },
		};

		rerender(<ChatPermissionsDialog controller={makeController({ policy: refreshedPolicy })} />);

		await waitFor(() => expect(screen.getByRole("combobox", { name: /phone mode/i })).toHaveTextContent("Allow"));
		expect(screen.getByRole("combobox", { name: /email mode/i })).toHaveTextContent("Allow");
		await user.click(screen.getByRole("button", { name: /save policy/i }));
		await waitFor(() =>
			expect(setPolicyMutate).toHaveBeenCalledWith({
				senderAgentId: SENDER_ID,
				pii: { ...refreshedPolicy.modes, email: "allow" },
			}),
		);
	});
});

test("shows a retry action when sharing permissions fail to load", async () => {
	const retry = vi.fn();
	render(
		<ChatPermissionsDialog
			controller={makeController({ policy: undefined, loadError: new Error("Offline"), retry })}
		/>,
	);
	expect(screen.getByRole("alert")).toHaveTextContent("Sharing permissions could not be loaded");
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(retry).toHaveBeenCalledOnce();
	expect(screen.queryByText("No sharing requests.")).not.toBeInTheDocument();
});
