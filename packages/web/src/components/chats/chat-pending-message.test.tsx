import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";
import { ChatPendingMessage, type LocalPendingMessage } from "@/components/chats/chat-pending-message";
import { TooltipProvider } from "@/components/ui/tooltip";

// Redaction chips inside the bubble use tooltips; the app provides this at the root route.
function renderWithTooltips(ui: ReactElement) {
	return render(<TooltipProvider>{ui}</TooltipProvider>);
}

function pending(overrides: Partial<LocalPendingMessage> = {}): LocalPendingMessage {
	return {
		clientMessageId: "client-1",
		content: "hello there",
		redacted: false,
		status: "sending",
		createdAt: "2026-06-01T00:00:00.000Z",
		...overrides,
	};
}

describe("ChatPendingMessage", () => {
	test("renders the in-flight content with a sending indicator and no retry", () => {
		renderWithTooltips(
			<ChatPendingMessage authorName="Tony" avatar={<span />} onRetry={vi.fn()} pending={pending()} />,
		);

		expect(screen.getByText("hello there")).toBeInTheDocument();
		expect(screen.getByText("Tony")).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("Sending…");
		expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
		expect(screen.queryByText(/redacted on this device/i)).not.toBeInTheDocument();
	});

	test("shows the on-device redaction note once the guard rewrote the content", () => {
		renderWithTooltips(
			<ChatPendingMessage
				authorName="Tony"
				avatar={<span />}
				pending={pending({ content: "reach me at [EMAIL_1]", redacted: true })}
			/>,
		);

		// The rampart placeholder renders as an inline chip, not raw text.
		expect(screen.getByText(/reach me at/)).toHaveTextContent("reach me at Email");
		expect(screen.getByText(/redacted on this device/i)).toBeInTheDocument();
	});

	test("a failed echo shows Not sent and a working Retry", async () => {
		const onRetry = vi.fn();
		renderWithTooltips(
			<ChatPendingMessage
				authorName="Tony"
				avatar={<span />}
				onRetry={onRetry}
				pending={pending({ status: "failed" })}
			/>,
		);

		expect(screen.getByText("Not sent")).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: /retry/i }));
		expect(onRetry).toHaveBeenCalledTimes(1);
	});
});
