import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatPiiReveal } from "@/components/agents/types";
import { ChatRevealsProvider } from "@/components/chats/chat-reveals-context";
import { RedactedText } from "@/components/chats/redacted-text";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useChatPiiReveals } from "@/lib/queries";

vi.mock("@/lib/queries", () => ({
	useChatPiiReveals: vi.fn(),
}));

const CHAT_ID = "chat-1";
const UNKNOWN_GRANT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const SECOND_UNKNOWN_GRANT_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

type RevealsQuery = ReturnType<typeof useChatPiiReveals>;

const mockUseChatPiiReveals = vi.mocked(useChatPiiReveals);
let queryState: RevealsQuery;
let refetch: ReturnType<typeof vi.fn>;

function makeQuery({
	reveals,
	dataUpdatedAt,
	isPending = false,
	isError = false,
}: {
	reveals: ChatPiiReveal[];
	dataUpdatedAt: number;
	isPending?: boolean;
	isError?: boolean;
}) {
	return {
		data: { chatId: CHAT_ID, reveals },
		dataUpdatedAt,
		isPending,
		isError,
		refetch,
	} as unknown as RevealsQuery;
}

function setQueryState(options: Parameters<typeof makeQuery>[0]) {
	queryState = makeQuery(options);
}

function reveal(id: string, value: string | null, revokedAt: string | null = null): ChatPiiReveal {
	return { id, category: "email", value, revokedAt };
}

function renderTree(text: string) {
	return (
		<TooltipProvider>
			<ChatRevealsProvider chatId={CHAT_ID}>
				<p>
					<RedactedText text={text} />
				</p>
			</ChatRevealsProvider>
		</TooltipProvider>
	);
}

describe("ChatRevealsProvider unknown grant ids", () => {
	beforeEach(() => {
		refetch = vi.fn(() => Promise.resolve(queryState));
		setQueryState({ reveals: [], dataUpdatedAt: 1 });
		mockUseChatPiiReveals.mockImplementation(() => queryState);
	});

	test("keeps a new unknown token neutral and refetches once for repeated renders and duplicate chips", async () => {
		const text = `one [[pii:${UNKNOWN_GRANT_ID}]] two [[pii:${UNKNOWN_GRANT_ID}]]`;
		const view = render(renderTree(text));

		expect(screen.getAllByText("Shared info")).toHaveLength(2);
		expect(screen.queryByText("Revoked")).not.toBeInTheDocument();
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));

		view.rerender(renderTree(text));

		expect(screen.getAllByText("Shared info")).toHaveLength(2);
		expect(screen.queryByText("Revoked")).not.toBeInTheDocument();
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
	});

	test("renders the generic revoked chip after a completed refetch still lacks the id", async () => {
		const view = render(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));

		setQueryState({ reveals: [], dataUpdatedAt: 2 });
		view.rerender(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));

		await waitFor(() => expect(screen.getByText("Revoked")).toBeInTheDocument());
		expect(refetch).toHaveBeenCalledTimes(1);
	});

	test("renders the value chip after a completed refetch contains the id", async () => {
		const view = render(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));

		setQueryState({ reveals: [reveal(UNKNOWN_GRANT_ID, "tony@example.com")], dataUpdatedAt: 2 });
		view.rerender(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));

		expect(screen.getByText("tony@example.com")).toBeInTheDocument();
		expect(screen.queryByText("Revoked")).not.toBeInTheDocument();
		expect(refetch).toHaveBeenCalledTimes(1);
	});

	test("keeps active-null reveals pending, refetches once, and renders the value when it arrives", async () => {
		setQueryState({ reveals: [reveal(UNKNOWN_GRANT_ID, null)], dataUpdatedAt: 1 });
		const view = render(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));

		expect(screen.getByText("Shared info")).toBeInTheDocument();
		expect(screen.queryByText("Email revoked")).not.toBeInTheDocument();
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));

		setQueryState({ reveals: [reveal(UNKNOWN_GRANT_ID, null)], dataUpdatedAt: 2 });
		view.rerender(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));

		expect(screen.getByText("Shared info")).toBeInTheDocument();
		expect(screen.queryByText("Revoked")).not.toBeInTheDocument();
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));

		setQueryState({ reveals: [reveal(UNKNOWN_GRANT_ID, "tony@example.com")], dataUpdatedAt: 3 });
		view.rerender(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));

		expect(screen.getByText("tony@example.com")).toBeInTheDocument();
		expect(screen.queryByText("Shared info")).not.toBeInTheDocument();
		expect(refetch).toHaveBeenCalledTimes(1);
	});

	test("renders revoked reveal rows with their category", () => {
		setQueryState({
			reveals: [reveal(UNKNOWN_GRANT_ID, null, "2026-07-01T00:00:00.000Z")],
			dataUpdatedAt: 1,
		});

		render(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));

		expect(screen.getByText("Email revoked")).toBeInTheDocument();
		expect(screen.queryByText("Shared info")).not.toBeInTheDocument();
		expect(refetch).not.toHaveBeenCalled();
	});

	test("keeps the chip neutral after a failed refetch", async () => {
		const view = render(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));

		setQueryState({ reveals: [], dataUpdatedAt: 1, isError: true });
		view.rerender(renderTree(`email [[pii:${UNKNOWN_GRANT_ID}]]`));

		expect(screen.getByText("Shared info")).toBeInTheDocument();
		expect(screen.queryByText("Revoked")).not.toBeInTheDocument();
		expect(refetch).toHaveBeenCalledTimes(1);
	});

	test("refetches once for a second different unknown id", async () => {
		const view = render(renderTree(`one [[pii:${UNKNOWN_GRANT_ID}]]`));
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));

		const text = `one [[pii:${UNKNOWN_GRANT_ID}]] two [[pii:${SECOND_UNKNOWN_GRANT_ID}]]`;
		view.rerender(renderTree(text));

		expect(screen.getAllByText("Shared info")).toHaveLength(2);
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2));

		view.rerender(renderTree(text));
		await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2));
	});
});
