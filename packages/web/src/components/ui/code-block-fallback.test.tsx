import { act, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createHighlighter: vi.fn() }));

vi.mock("shiki", () => ({ createHighlighter: mocks.createHighlighter }));

import { CodeBlock } from "./code-block";

describe("CodeBlock fallback", () => {
	test("keeps the latest command readable when asynchronous highlighting fails, including on remount", async () => {
		let reject!: (error: Error) => void;
		mocks.createHighlighter.mockReturnValue(
			new Promise((_resolve, fail) => {
				reject = fail;
			}),
		);
		const { rerender, unmount } = render(<CodeBlock code="yello login" lang="bash" />);
		expect(screen.getByText("yello login")).toBeVisible();
		rerender(<CodeBlock code="yello status" lang="bash" />);
		await act(async () => reject(new Error("Highlighter unavailable")));
		expect(screen.getByText("yello status")).toBeVisible();
		expect(screen.queryByText("yello login")).not.toBeInTheDocument();
		unmount();
		await act(async () => {
			render(<CodeBlock code="yello --help" lang="bash" />);
		});
		expect(screen.getByText("yello --help")).toBeVisible();
	});
});
