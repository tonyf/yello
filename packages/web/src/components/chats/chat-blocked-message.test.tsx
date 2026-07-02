import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { ChatMessageRejection, ChatPermissionRequest } from "@/components/agents/types";
import {
	activeBlockedKeys,
	ChatBlockedMessage,
	classifyRejection,
	type LocalBlockedMessage,
	mergeThreadItems,
	toBlockedView,
} from "@/components/chats/chat-blocked-message";
import type { LocalPendingMessage } from "@/components/chats/chat-pending-message";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatSendError, ChatSendErrorBody } from "@/lib/queries";
import type { VerifiedChatMessage } from "@/lib/s2-chat";

// ChatBlockedMessage only borrows CATEGORY_LABELS from chat-permissions, whose module imports these hooks;
// stub them so importing the component tree has no real network/auth side effects. The component itself
// calls none of them.
vi.mock("@/lib/queries", () => ({
	useAgents: () => ({ data: [] }),
	useChatPermissions: () => ({ data: undefined }),
	useApprovePermissionRequest: () => ({ mutateAsync: vi.fn() }),
	useDenyPermissionRequest: () => ({ mutateAsync: vi.fn() }),
	useSetChatPolicy: () => ({ mutateAsync: vi.fn() }),
	useRevokeChatGrant: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useActiveOrganization: () => ({ data: undefined }) },
}));

function sendError(status: number, body: ChatSendErrorBody): ChatSendError {
	return { name: "ChatSendError", message: body.error, status, body } as ChatSendError;
}

function message(overrides: Partial<VerifiedChatMessage> = {}): VerifiedChatMessage {
	return {
		v: 1,
		id: "m1",
		chatId: "chat-1",
		organizationId: "org-1",
		authorUserId: "user-sender",
		createdAt: "2026-06-01T00:00:00.000Z",
		content: "delivered",
		contentSha256: "hash",
		signature: { kid: "k", alg: "ES256", value: "sig" },
		seqNum: 1,
		timestamp: 1000,
		isValid: true,
		...overrides,
	};
}

function durableRejection(overrides: Partial<ChatMessageRejection> = {}): ChatMessageRejection {
	return {
		id: "rej-1",
		chatId: "chat-1",
		authorUserId: "user-sender",
		recipientUserId: "user-recipient",
		clientMessageId: null,
		reason: "permission_denied",
		categories: ["email"],
		permissionRequestIds: [],
		detail: null,
		redactedContent: "Reach me at [redacted email]",
		createdAt: "2026-06-01T00:00:02.000Z",
		expiresAt: "2026-07-01T00:00:00.000Z",
		...overrides,
	};
}

function localBlocked(overrides: Partial<LocalBlockedMessage> = {}): LocalBlockedMessage {
	return {
		localId: "local-1",
		clientMessageId: "client-1",
		content: "Reach me at t***@example.com",
		reason: "permission_required",
		categories: ["email"],
		requests: [{ id: "req-1", category: "email", preview: "t***@example.com" }],
		createdAt: "2026-06-01T00:00:03.000Z",
		...overrides,
	};
}

function localPending(overrides: Partial<LocalPendingMessage> = {}): LocalPendingMessage {
	return {
		clientMessageId: "pending-client-1",
		content: "on its way",
		redacted: false,
		status: "sending",
		createdAt: "2026-06-01T00:00:06.000Z",
		...overrides,
	};
}

// Redaction chips in blocked content use tooltips; the app provides this at the root route.
function renderWithTooltips(ui: React.ReactElement) {
	return render(<TooltipProvider>{ui}</TooltipProvider>);
}

const PENDING_REQUEST: ChatPermissionRequest = {
	id: "req-1",
	kind: "pii",
	category: "email",
	preview: "t***@example.com",
	context: null,
	status: "pending",
	createdAt: "2026-06-01T00:00:03.000Z",
	decidedAt: null,
	expiresAt: null,
};

describe("classifyRejection", () => {
	test("permission_required carries the request previews and categories", () => {
		const result = classifyRejection(
			sendError(403, {
				error: "permission_required",
				requests: [{ id: "req-1", kind: "pii", category: "email", preview: "t***@example.com", status: "pending" }],
				retryable: true,
			}),
		);
		expect(result).toEqual({
			reason: "permission_required",
			categories: ["email"],
			requests: [{ id: "req-1", category: "email", preview: "t***@example.com" }],
		});
	});

	test("permission_denied keeps the categories", () => {
		expect(
			classifyRejection(sendError(403, { error: "permission_denied", categories: ["ssn"], retryable: false })),
		).toEqual({ reason: "permission_denied", categories: ["ssn"] });
	});

	test("empty-after-sanitization 400 is a rejection", () => {
		expect(classifyRejection(sendError(400, { error: "Message content is empty after sanitization" }))).toEqual({
			reason: "empty_after_sanitization",
			categories: [],
		});
	});

	test("an unknown 403 reason string is treated as a conversation-policy rejection", () => {
		expect(classifyRejection(sendError(403, { error: "This chat may not discuss pricing." }))).toEqual({
			reason: "policy_rejected",
			categories: [],
			detail: "This chat may not discuss pricing.",
		});
	});

	test("transient failures produce no blocked item", () => {
		expect(classifyRejection(sendError(503, { error: "Service unavailable" }))).toBeNull();
		expect(classifyRejection(sendError(0, { error: "Failed to send message" }))).toBeNull();
	});
});

describe("mergeThreadItems", () => {
	test("dedupes a durable rejection against a local item with the same clientMessageId, preferring local", () => {
		const local = localBlocked({ clientMessageId: "dup" });
		const dupe = durableRejection({ id: "rej-dup", clientMessageId: "dup", createdAt: "2026-06-01T00:00:02.500Z" });
		const items = mergeThreadItems([message()], [dupe], [local]);

		expect(items.map((i) => i.kind)).toEqual(["message", "blocked"]);
		expect(items.some((i) => i.kind === "rejection")).toBe(false);
		const blocked = items.find((i) => i.kind === "blocked");
		expect(blocked?.kind === "blocked" && blocked.blocked.localId).toBe("local-1");
	});

	test("keeps a durable rejection whose clientMessageId does not collide, sorted by time", () => {
		const local = localBlocked({ clientMessageId: "client-1", createdAt: "2026-06-01T00:00:05.000Z" });
		const other = durableRejection({
			id: "rej-other",
			clientMessageId: "other",
			createdAt: "2026-06-01T00:00:01.000Z",
		});
		const items = mergeThreadItems(
			[message({ timestamp: Date.parse("2026-06-01T00:00:00.000Z") })],
			[other],
			[local],
		);

		expect(items.map((i) => i.kind)).toEqual(["message", "rejection", "blocked"]);
	});

	test("appends a pending echo after delivered messages, keyed by clientMessageId", () => {
		const items = mergeThreadItems([message()], [], [], [localPending()]);

		expect(items.map((i) => i.kind)).toEqual(["message", "pending"]);
		const pending = items.find((i) => i.kind === "pending");
		expect(pending?.key).toBe("pending-pending-client-1");
	});

	test("drops a pending echo once its delivered twin arrives on the stream", () => {
		const delivered = message({ id: "dup" });
		const items = mergeThreadItems([delivered], [], [], [localPending({ clientMessageId: "dup" })]);

		expect(items.map((i) => i.kind)).toEqual(["message"]);
	});

	test("drops a durable rejection once its send got through (approve → resend → delivered)", () => {
		const delivered = message({ id: "client-1" });
		const items = mergeThreadItems([delivered], [durableRejection({ clientMessageId: "client-1" })], []);

		expect(items.map((i) => i.kind)).toEqual(["message"]);
	});

	test("keeps a durable rejection when the matching record failed verification", () => {
		// An isValid=false record renders as a placeholder, not a delivery — the actionable
		// rejection bubble must survive alongside it.
		const unverified = message({ id: "client-1", isValid: false });
		const items = mergeThreadItems([unverified], [durableRejection({ clientMessageId: "client-1" })], []);

		expect(items.map((i) => i.kind)).toEqual(["message", "rejection"]);
	});

	test("drops a pending echo superseded by a blocked item or durable rejection", () => {
		const blockedItems = mergeThreadItems(
			[],
			[],
			[localBlocked({ clientMessageId: "dup" })],
			[localPending({ clientMessageId: "dup" })],
		);
		expect(blockedItems.map((i) => i.kind)).toEqual(["blocked"]);

		const rejectionItems = mergeThreadItems(
			[],
			[durableRejection({ clientMessageId: "dup2" })],
			[],
			[localPending({ clientMessageId: "dup2" })],
		);
		expect(rejectionItems.map((i) => i.kind)).toEqual(["rejection"]);
	});
});

describe("ChatBlockedMessage", () => {
	test("renders a durable blocked item with the label, redacted content, and category reason", () => {
		renderWithTooltips(<ChatBlockedMessage requests={[]} view={toBlockedView(durableRejection())} />);

		expect(screen.getByText("Not delivered")).toBeInTheDocument();
		// The server's `[redacted email]` marker renders as an inline chip, not raw text.
		expect(screen.getByText(/Reach me at/)).toHaveTextContent("Reach me at Email");
		expect(screen.getByText(/Contains Email your sharing policy doesn't allow\./)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /resend/i })).not.toBeInTheDocument();
	});

	test("a local item awaiting approval offers Review but holds Resend (it would only bounce again)", async () => {
		const onReview = vi.fn();
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithTooltips(
			<ChatBlockedMessage
				onResend={vi.fn()}
				onReview={onReview}
				requests={[PENDING_REQUEST]}
				view={toBlockedView(localBlocked())}
			/>,
		);

		expect(screen.getByText(/Waiting for approval to share t\*\*\*@example\.com/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /resend/i })).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /review/i }));
		expect(onReview).toHaveBeenCalledTimes(1);
	});

	test("a freshly blocked local item is review-only before the permissions query catches up", () => {
		// The 403 minted req-1 as pending, but the polled permissions query hasn't returned it yet.
		renderWithTooltips(
			<ChatBlockedMessage
				onResend={vi.fn()}
				onReview={vi.fn()}
				requests={[]}
				view={toBlockedView(localBlocked())}
			/>,
		);

		expect(screen.getByText(/Waiting for approval to share t\*\*\*@example\.com/)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /review/i })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /resend/i })).not.toBeInTheDocument();
	});

	test("an approved local item swaps Review for a working Resend", async () => {
		const onResend = vi.fn();
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithTooltips(
			<ChatBlockedMessage
				onResend={onResend}
				onReview={vi.fn()}
				requests={[{ ...PENDING_REQUEST, status: "approved" }]}
				view={toBlockedView(localBlocked())}
			/>,
		);

		expect(screen.getByText(/Approved — resend to deliver/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /review/i })).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /resend/i }));
		expect(onResend).toHaveBeenCalledTimes(1);
	});

	test("a durable permission_required item never offers Resend", () => {
		renderWithTooltips(
			<ChatBlockedMessage
				onReview={vi.fn()}
				requests={[]}
				view={toBlockedView(durableRejection({ reason: "permission_required", permissionRequestIds: ["req-1"] }))}
			/>,
		);

		expect(screen.queryByRole("button", { name: /resend/i })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: /review/i })).toBeInTheDocument();
	});

	test("compact mode keeps the label and content but drops the reason and actions", () => {
		renderWithTooltips(
			<ChatBlockedMessage
				compact
				onResend={vi.fn()}
				onReview={vi.fn()}
				requests={[{ ...PENDING_REQUEST, status: "approved" }]}
				view={toBlockedView(localBlocked())}
			/>,
		);

		expect(screen.getByText("Not delivered")).toBeInTheDocument();
		expect(screen.getByText(/Reach me at/)).toBeInTheDocument();
		expect(screen.queryByText(/Approved/)).not.toBeInTheDocument();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});
});

describe("activeBlockedKeys", () => {
	const SENDER = "user-sender";

	test("the newest attempt at the same request is live; older ones are superseded", () => {
		// Both attempts share req-1 (the server reuses one request per chat/sender/value).
		const older = localBlocked({
			localId: "local-old",
			clientMessageId: "c-old",
			createdAt: "2026-06-01T00:00:01.000Z",
		});
		const newer = localBlocked({
			localId: "local-new",
			clientMessageId: "c-new",
			createdAt: "2026-06-01T00:00:02.000Z",
		});
		const items = mergeThreadItems([], [], [older, newer]);

		const active = activeBlockedKeys(items, SENDER);
		expect(active.has("local-new")).toBe(true);
		expect(active.has("local-old")).toBe(false);
	});

	test("a newer attempt at a different request leaves the older one actionable", () => {
		const email = localBlocked({
			localId: "local-email",
			clientMessageId: "c-email",
			createdAt: "2026-06-01T00:00:01.000Z",
		});
		const phone = localBlocked({
			localId: "local-phone",
			clientMessageId: "c-phone",
			categories: ["phone"],
			requests: [{ id: "req-2", category: "phone", preview: "…1234" }],
			createdAt: "2026-06-01T00:00:02.000Z",
		});
		const items = mergeThreadItems([], [], [email, phone]);

		const active = activeBlockedKeys(items, SENDER);
		expect(active.has("local-email")).toBe(true);
		expect(active.has("local-phone")).toBe(true);
	});

	test("an unrelated later message from the sender does not supersede a still-pending attempt", () => {
		// The blocked send still needs review/resend; sending other messages must not bury its controls.
		const blocked = durableRejection({
			reason: "permission_required",
			permissionRequestIds: ["req-1"],
			createdAt: "2026-06-01T00:00:02.000Z",
		});
		const unrelated = message({ id: "m2", timestamp: Date.parse("2026-06-01T00:00:05.000Z") });
		const items = mergeThreadItems([unrelated], [blocked], []);

		expect(activeBlockedKeys(items, SENDER, [blocked]).has("rej-1")).toBe(true);
	});

	test("a delivered resend covering the same request supersedes the older attempt", () => {
		// The "same PII approved on a later send" flow: attempt 2 is approved and resent, so its
		// delivered message (linked through its rejection twin) compacts attempt 1's bubble.
		const attempt1 = durableRejection({
			reason: "permission_required",
			permissionRequestIds: ["req-1"],
			createdAt: "2026-06-01T00:00:02.000Z",
		});
		const attempt2 = durableRejection({
			id: "rej-2",
			clientMessageId: "c2",
			reason: "permission_required",
			permissionRequestIds: ["req-1"],
			createdAt: "2026-06-01T00:00:03.000Z",
		});
		const delivered = message({ id: "c2", timestamp: Date.parse("2026-06-01T00:00:05.000Z") });
		const items = mergeThreadItems([delivered], [attempt1, attempt2], []);

		// attempt2's rejection dedupes away (it delivered); attempt1 goes compact.
		expect(items.map((i) => i.kind)).toEqual(["rejection", "message"]);
		expect(activeBlockedKeys(items, SENDER, [attempt1, attempt2]).has("rej-1")).toBe(false);
	});

	test("a request-less rejection compacts once the same author sends anything later", () => {
		const policy = durableRejection({
			reason: "policy_rejected",
			categories: [],
			detail: "No pricing talk.",
			createdAt: "2026-06-01T00:00:02.000Z",
		});
		const later = message({ id: "m2", timestamp: Date.parse("2026-06-01T00:00:05.000Z") });
		const items = mergeThreadItems([later], [policy], []);

		expect(activeBlockedKeys(items, SENDER, [policy]).has("rej-1")).toBe(false);
	});

	test("a reply from the other participant does not supersede the sender's blocked attempt", () => {
		const rejection = durableRejection({ createdAt: "2026-06-01T00:00:02.000Z" });
		const reply = message({
			id: "m2",
			authorUserId: "user-recipient",
			timestamp: Date.parse("2026-06-01T00:00:05.000Z"),
		});
		const items = mergeThreadItems([reply], [rejection], []);

		expect(activeBlockedKeys(items, SENDER, [rejection]).has("rej-1")).toBe(true);
	});
});
