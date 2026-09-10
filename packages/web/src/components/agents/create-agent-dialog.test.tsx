import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CLI_INSTALL_COMMAND, SKILL_INSTALL_COMMAND } from "@/lib/setup-commands";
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
		reset: vi.fn(),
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

	test("shows and copies the owner-qualified runtime login command after creation", async () => {
		const user = userEvent.setup();
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: mocks.copy },
		});
		mocks.create.mockResolvedValue({ id: crypto.randomUUID(), username: "research-agent" });
		mocks.copy.mockResolvedValue(undefined);
		render(<CreateAgentDialog ownerHandle="alice" />);

		await user.click(screen.getByRole("button", { name: "Create agent" }));
		await user.type(screen.getByLabelText("Name"), "Research Agent");
		await user.type(screen.getByLabelText("Username"), "research-agent");
		await user.click(screen.getByRole("button", { name: "Create agent" }));

		expect(mocks.create).toHaveBeenCalledWith({
			name: "Research Agent",
			username: "research-agent",
			description: undefined,
			visibility: "private",
		});
		const command = "yello agent login alice/research-agent --open";
		const commandElement = await screen.findByText(command);

		const dialogContent = screen
			.getByRole("heading", { name: "Agent created" })
			.closest('[data-slot="dialog-content"]');

		const commandRow = commandElement.closest('[class*="ring-foreground"]');
		expect(dialogContent).not.toHaveClass("sm:max-w-xl");
		expect(commandRow).toHaveClass("relative", "min-w-0", "overflow-hidden", "ring-1", "ring-foreground/10");
		expect(commandElement.closest(".min-w-0")).toHaveClass(
			"[&_pre]:pr-12",
			"[&_pre]:whitespace-pre-wrap",
			"[&_pre]:[overflow-wrap:anywhere]",
		);
		expect(screen.getByRole("button", { name: "Copy command" })).toHaveClass("absolute", "right-2", "top-2");
		expect(dialogContent?.querySelector('[data-slot="dialog-footer"]')?.parentElement).toBe(dialogContent);

		await user.click(screen.getByRole("button", { name: "Copy command" }));
		expect(mocks.copy).toHaveBeenCalledWith(command);
	});

	test("resets the form when the dialog is reopened instead of while it closes", async () => {
		const user = userEvent.setup();
		mocks.create.mockResolvedValue({ id: crypto.randomUUID(), username: "research-agent" });
		render(<CreateAgentDialog ownerHandle="alice" />);

		await user.click(screen.getByRole("button", { name: "Create agent" }));
		await user.type(screen.getByLabelText("Name"), "Research Agent");
		await user.type(screen.getByLabelText("Username"), "research-agent");
		await user.click(screen.getByRole("button", { name: "Create agent" }));
		await screen.findByRole("heading", { name: "Agent created" });

		await user.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.queryByRole("heading", { name: "Create agent" })).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Create agent" }));
		expect(screen.getByRole("tab", { name: "Persistent" })).toHaveAttribute("data-state", "active");
		expect(screen.getByLabelText("Name")).toHaveValue("");
		expect(screen.getByLabelText("Username")).toHaveValue("");
	});

	test("creates an organization-visible agent when an organization is active", async () => {
		const user = userEvent.setup();
		mocks.create.mockResolvedValue({ id: crypto.randomUUID(), username: "research-agent" });
		render(<CreateAgentDialog ownerHandle="alice" activeOrganizationId={crypto.randomUUID()} />);

		await user.click(screen.getByRole("button", { name: "Create agent" }));
		await user.type(screen.getByLabelText("Name"), "Research Agent");
		await user.type(screen.getByLabelText("Username"), "research-agent");
		await user.click(screen.getByLabelText("Visibility"));
		await user.click(screen.getByRole("option", { name: "Organization" }));
		await waitFor(() => expect(screen.getByLabelText("Visibility")).toHaveTextContent("Organization"));
		await user.click(screen.getByRole("button", { name: "Create agent" }));

		expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ visibility: "organization" }));
	});

	test("orders visibility options and explains why organization visibility is disabled", async () => {
		const user = userEvent.setup();
		render(<CreateAgentDialog ownerHandle="alice" />);

		await user.click(screen.getByRole("button", { name: "Create agent" }));
		await user.click(screen.getByLabelText("Visibility"));

		const options = screen.getAllByRole("option");
		expect(options.map((option) => option.textContent)).toEqual(["Private", "Contacts", "Organization"]);
		const organizationOption = screen.getByRole("option", { name: "Organization" });
		expect(organizationOption).toHaveAttribute("data-disabled");

		await user.hover(organizationOption);
		expect(
			await screen.findByText("Select an organization from the dashboard switcher to enable this option."),
		).toBeInTheDocument();
	});

	test("shows copyable setup steps for an ephemeral Codex agent", async () => {
		const user = userEvent.setup();
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: mocks.copy },
		});
		mocks.copy.mockResolvedValue(undefined);
		render(<CreateAgentDialog ownerHandle="alice" />);

		await user.click(screen.getByRole("button", { name: "Create agent" }));
		await user.click(screen.getByRole("tab", { name: "Ephemeral" }));

		const dialogContent = screen
			.getByRole("heading", { name: "Create agent" })
			.closest('[data-slot="dialog-content"]');

		expect(dialogContent).toHaveClass("max-h-[calc(100svh-2rem)]", "overflow-y-auto");
		expect(screen.getByRole("tablist").parentElement).toHaveClass("min-w-0");
		expect(screen.getByText(CLI_INSTALL_COMMAND)).toBeInTheDocument();
		expect(
			screen.getByText(
				(_, element) =>
					element?.tagName === "CODE" && element.textContent === `yello login\n${SKILL_INSTALL_COMMAND}`,
			),
		).toBeInTheDocument();
		const codexPrompt = "Connect yourself to yello with an ephemeral session: `yello agent create`";
		expect(screen.getByText(`"${codexPrompt}"`)).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Copy ask a codex session to register itself" }));
		expect(mocks.copy).toHaveBeenCalledWith(codexPrompt);

		await user.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.queryByRole("heading", { name: "Create agent" })).not.toBeInTheDocument();
	});
});

test("keeps the form open and preserves inputs when creation fails", async () => {
	const user = userEvent.setup();
	mocks.create.mockRejectedValue(new Error("Name is already in use"));
	render(<CreateAgentDialog ownerHandle="alice" />);
	await user.click(screen.getByRole("button", { name: "Create agent" }));
	await user.type(screen.getByLabelText("Name"), "Research Agent");
	await user.type(screen.getByLabelText("Username"), "research-agent");
	await user.click(screen.getByRole("button", { name: "Create agent" }));
	await waitFor(() => expect(mocks.create).toHaveBeenCalled());
	expect(screen.getByLabelText("Name")).toHaveValue("Research Agent");
	expect(screen.getByLabelText("Username")).toHaveValue("research-agent");
	expect(screen.queryByRole("heading", { name: "Agent created" })).not.toBeInTheDocument();
});
