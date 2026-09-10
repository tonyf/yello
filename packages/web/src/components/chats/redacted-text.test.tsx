import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, test } from "vitest";
import { ChatRevealsContext, type ChatRevealsContextValue } from "@/components/chats/chat-reveals-context";
import { parseRedactedSegments, RedactedText } from "@/components/chats/redacted-text";
import { TooltipProvider } from "@/components/ui/tooltip";

// Chips use tooltips; the app provides this at the root route.
function renderWithTooltips(ui: ReactElement) {
	return render(<TooltipProvider>{ui}</TooltipProvider>);
}

type TestChatRevealsContextValue = Omit<ChatRevealsContextValue, "missingIds" | "reportUnknownGrantId"> &
	Partial<Pick<ChatRevealsContextValue, "missingIds" | "reportUnknownGrantId">>;

function renderWithReveals(ui: ReactElement, value: TestChatRevealsContextValue) {
	return render(
		<TooltipProvider>
			<ChatRevealsContext.Provider
				value={{
					missingIds: new Set(),
					reportUnknownGrantId: () => {},
					...value,
				}}
			>
				{ui}
			</ChatRevealsContext.Provider>
		</TooltipProvider>,
	);
}

const GRANT_ID = "0b0e6f0a-6a52-4a3f-9df0-64a5b9f7f0d3";

const UNKNOWN_GRANT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

describe("parseRedactedSegments", () => {
	test("plain text passes through as a single segment", () => {
		expect(parseRedactedSegments("just a normal message")).toEqual([{ kind: "text", text: "just a normal message" }]);
	});

	test("splits device placeholders and keeps surrounding text intact", () => {
		const segments = parseRedactedSegments("reach me at [EMAIL_1] tomorrow");
		expect(segments).toEqual([
			{ kind: "text", text: "reach me at " },
			{ kind: "token", label: "Email", index: null, origin: "device", raw: "[EMAIL_1]" },
			{ kind: "text", text: " tomorrow" },
		]);
	});

	test("recognizes server sanitizer markers", () => {
		const segments = parseRedactedSegments("call [redacted phone] or [redacted api key]");
		expect(segments.filter((s) => s.kind === "token")).toEqual([
			{ kind: "token", label: "Phone", index: null, origin: "server", raw: "[redacted phone]" },
			{ kind: "token", label: "API key", index: null, origin: "server", raw: "[redacted api key]" },
		]);
	});

	test("numbers entities only when a label has several distinct ones", () => {
		const segments = parseRedactedSegments("[EMAIL_1] and [EMAIL_2], plus [PHONE_1] and [PHONE_1]");
		const tokens = segments.filter((s) => s.kind === "token");
		expect(tokens.map((t) => [t.label, t.index])).toEqual([
			["Email", 1],
			["Email", 2],
			["Phone", null],
			["Phone", null],
		]);
	});

	test("multi-word labels map to friendly names", () => {
		const segments = parseRedactedSegments("[CREDIT_CARD_1] and [GIVEN_NAME_1]");
		expect(segments.filter((s) => s.kind === "token").map((t) => t.label)).toEqual(["Card", "First name"]);
	});

	test("unknown bracket tokens the user typed stay plain text", () => {
		expect(parseRedactedSegments("see [SHOUTING_1] and [redacted feelings]")).toEqual([
			{ kind: "text", text: "see [SHOUTING_1] and [redacted feelings]" },
		]);
	});

	test("recognizes granted PII markers", () => {
		const segments = parseRedactedSegments(`shared [[pii:${GRANT_ID}]] with permission`);
		expect(segments).toEqual([
			{ kind: "text", text: "shared " },
			{ kind: "token", origin: "grant", grantId: GRANT_ID, raw: `[[pii:${GRANT_ID}]]` },
			{ kind: "text", text: " with permission" },
		]);
	});

	test("malformed granted PII markers stay plain text", () => {
		expect(parseRedactedSegments(`bad [[pii:notauuid]] and [pii:${GRANT_ID}]`)).toEqual([
			{ kind: "text", text: `bad [[pii:notauuid]] and [pii:${GRANT_ID}]` },
		]);
	});
});

describe("RedactedText", () => {
	test("renders chips inline with the message text", () => {
		renderWithTooltips(
			<p data-testid="content">
				<RedactedText text="reach me at [EMAIL_1] or [redacted phone]" />
			</p>,
		);
		const content = screen.getByTestId("content");
		expect(content).toHaveTextContent("reach me at Email or Phone");
		expect(content.textContent).not.toContain("[EMAIL_1]");
		expect(content.textContent).not.toContain("[redacted phone]");
	});

	test("renders plain text without any wrapper elements", () => {
		renderWithTooltips(
			<p data-testid="content">
				<RedactedText text="no secrets here" />
			</p>,
		);
		expect(screen.getByTestId("content").innerHTML).toBe("no secrets here");
	});

	test("renders active granted PII values inline", () => {
		renderWithReveals(
			<p data-testid="content">
				<RedactedText text={`email [[pii:${GRANT_ID}]]`} />
			</p>,
			{
				status: "ready",
				byId: new Map([[GRANT_ID, { category: "email" as const, value: "tony@example.com", revoked: false }]]),
			},
		);
		const content = screen.getByTestId("content");
		expect(content).toHaveTextContent("email tony@example.com");
		expect(content.textContent).not.toContain("[[pii:");
	});

	test("renders active-null granted PII values as pending shared info", () => {
		renderWithReveals(
			<p>
				<RedactedText text={`email [[pii:${GRANT_ID}]]`} />
			</p>,
			{
				status: "ready",
				byId: new Map([[GRANT_ID, { category: "email" as const, value: null, revoked: false }]]),
			},
		);
		expect(screen.getByText("Shared info")).toBeInTheDocument();
		expect(screen.queryByText("Email revoked")).not.toBeInTheDocument();
	});

	test("renders revoked granted PII values with their category", () => {
		renderWithReveals(
			<p>
				<RedactedText text={`email [[pii:${GRANT_ID}]]`} />
			</p>,
			{
				status: "ready",
				byId: new Map([[GRANT_ID, { category: "email" as const, value: null, revoked: true }]]),
			},
		);
		expect(screen.getByText("Email revoked")).toBeInTheDocument();
	});

	test("renders confirmed-missing granted PII values as revoked", () => {
		renderWithReveals(
			<p>
				<RedactedText text={`email [[pii:${UNKNOWN_GRANT_ID}]]`} />
			</p>,
			{ status: "ready", byId: new Map(), missingIds: new Set([UNKNOWN_GRANT_ID]) },
		);
		expect(screen.getByText("Revoked")).toBeInTheDocument();
	});

	test("renders loading granted PII values without flashing revoked state", () => {
		renderWithReveals(
			<p>
				<RedactedText text={`email [[pii:${GRANT_ID}]]`} />
			</p>,
			{ status: "loading", byId: new Map() },
		);
		expect(screen.getByText("Shared info")).toBeInTheDocument();
		expect(screen.queryByText("Revoked")).not.toBeInTheDocument();
	});
});
