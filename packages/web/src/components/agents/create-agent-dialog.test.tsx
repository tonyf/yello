import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CreateAgentDialog } from "./create-agent-dialog";

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	copy: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
	useCreatePersistentAgent: () => ({
		mutateAsync: mocks.create,
		isPending: false,
		error: null,
	}),
}));

vi.mock("@/components/ui/code-block", () => ({
	CodeBlock: ({ code, className }: { code: string; className?: string }) => (
		<div className={className}>
			<pre>
				<code>{code}</code>
			</pre>
		</div>
	),
}));

describe("CreateAgentDialog", () => {
	beforeEach(() => {
		mocks.create.mockReset();
		mocks.copy.mockReset();
	});

	test("shows and copies the username-based runtime binding command after creation", async () => {
		const user = userEvent.setup();
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: mocks.copy },
		});
		mocks.create.mockResolvedValue({ id: crypto.randomUUID(), username: "research-agent" });
		mocks.copy.mockResolvedValue(undefined);
		render(<CreateAgentDialog />);

		await user.click(screen.getByRole("button", { name: "Create agent" }));
		await user.type(screen.getByLabelText("Name"), "Research Agent");
		await user.type(screen.getByLabelText("Username"), "research-agent");
		await user.click(screen.getByRole("button", { name: "Create agent" }));

		const command = "yello login --agent --profile research-agent --open";
		const commandElement = await screen.findByText(command);
		const dialogContent = screen
			.getByRole("heading", { name: "Agent created" })
			.closest('[data-slot="dialog-content"]');
		const commandRow = commandElement.closest('[class*="ring-foreground"]');
		expect(dialogContent).not.toHaveClass("sm:max-w-xl");
		expect(commandRow).toHaveClass("relative", "min-w-0", "overflow-hidden", "ring-1", "ring-foreground/10");
		expect(commandElement.closest(".min-w-0")).toHaveClass(
			"[&_pre]:pr-12",
			"[&_pre]:[scrollbar-width:none]",
			"[&_pre::-webkit-scrollbar]:hidden",
		);
		expect(screen.getByRole("button", { name: "Copy command" })).toHaveClass("absolute", "right-2", "top-2");
		expect(dialogContent?.querySelector('[data-slot="dialog-footer"]')?.parentElement).toBe(dialogContent);

		await user.click(screen.getByRole("button", { name: "Copy command" }));
		expect(mocks.copy).toHaveBeenCalledWith(command);
	});
});
