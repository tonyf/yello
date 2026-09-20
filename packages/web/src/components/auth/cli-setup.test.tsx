import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import {
	CLI_INSTALL_COMMAND,
	CLI_LOGIN_COMMAND,
	CLI_WINDOWS_INSTALL_COMMAND,
	CLAUDE_PLUGIN_COMMAND,
	CODEX_PLUGIN_COMMAND,
	HOST_SETUP_GUIDES,
	HERMES_INSTALL_COMMAND,
	PI_INSTALL_COMMAND,
	SKILL_INSTALL_COMMAND,
} from "@/lib/setup-commands";
import { CLISetup } from "./cli-setup";

test("copies the public agent setup link from either platform tab", async () => {
	const user = userEvent.setup();
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
	render(<CLISetup destination="/dashboard" />);
	expect(screen.getByText("Paste this link in your agent chat")).toBeVisible();
	const button = screen.getByRole("button", { name: "Copy agent setup link" });
	expect(button).toHaveTextContent("https://yello.sh/onboarding.md");
	button.focus();
	await user.keyboard("{Enter}");
	expect(copy).toHaveBeenLastCalledWith("https://yello.sh/onboarding.md");
	await user.click(screen.getByRole("tab", { name: "Windows" }));
	await user.click(button);
	expect(copy).toHaveBeenLastCalledWith("https://yello.sh/onboarding.md");
	expect(notifications.success).toHaveBeenCalledWith("Link copied");
});

test("keeps the agent setup URL visible when copying fails", async () => {
	const user = userEvent.setup();
	vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied"));
	render(<CLISetup destination="/dashboard" />);
	await user.click(screen.getByRole("button", { name: "Copy agent setup link" }));
	expect(notifications.error).toHaveBeenCalledWith("Couldn't copy. Select the link and copy it manually.");
	expect(screen.getByText("https://yello.sh/onboarding.md")).toBeVisible();
});

const notifications = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("sonner", () => ({ toast: notifications }));

const replace = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("location", { origin: "https://yello.test", replace });
});

test("copies the selected platform installer and login command", async () => {
	const user = userEvent.setup();
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
	render(<CLISetup destination="/dashboard/agents" />);
	expect(screen.getByRole("button", { name: "Copy install the cli" })).toHaveTextContent(CLI_INSTALL_COMMAND);
	await user.click(screen.getByRole("button", { name: "Copy install the cli" }));
	expect(copy).toHaveBeenLastCalledWith(CLI_INSTALL_COMMAND);
	await user.click(screen.getByRole("tab", { name: "Windows" }));
	expect(screen.getByRole("button", { name: "Copy install with powershell" })).toHaveTextContent(
		CLI_WINDOWS_INSTALL_COMMAND,
	);
	await user.click(screen.getByRole("button", { name: "Copy install with powershell" }));
	expect(copy).toHaveBeenLastCalledWith(CLI_WINDOWS_INSTALL_COMMAND);
	await user.click(screen.getByRole("button", { name: "Copy sign in" }));
	expect(copy).toHaveBeenLastCalledWith(CLI_LOGIN_COMMAND);
	await user.click(screen.getByRole("tab", { name: "macOS / Linux" }));
	await user.click(screen.getByRole("button", { name: "Copy install the plugin" }));
	expect(copy).toHaveBeenLastCalledWith(CLAUDE_PLUGIN_COMMAND);
	expect(screen.getByRole("link", { name: "Claude Code setup guide" })).toHaveAttribute(
		"href",
		HOST_SETUP_GUIDES.claude,
	);
	expect(screen.getByRole("link", { name: "channel fallback" })).toHaveAttribute(
		"href",
		`${HOST_SETUP_GUIDES.claude}#use-the-channel-fallback`,
	);
	await user.click(screen.getByRole("tab", { name: "Codex" }));
	await user.click(screen.getByRole("button", { name: "Copy install the plugin" }));
	expect(copy).toHaveBeenLastCalledWith(CODEX_PLUGIN_COMMAND);
	expect(screen.getByRole("link", { name: "Codex setup guide" })).toHaveAttribute("href", HOST_SETUP_GUIDES.codex);
	await user.click(screen.getByRole("tab", { name: "Pi" }));
	await user.click(screen.getByRole("button", { name: "Copy install the pi package" }));
	expect(copy).toHaveBeenLastCalledWith(PI_INSTALL_COMMAND);
	expect(screen.getByRole("link", { name: "Pi setup guide" })).toHaveAttribute("href", HOST_SETUP_GUIDES.pi);
	await user.click(screen.getByRole("tab", { name: "Hermes" }));
	await user.click(screen.getByRole("button", { name: "Copy install the hermes plugin" }));
	expect(copy).toHaveBeenLastCalledWith(HERMES_INSTALL_COMMAND);
	expect(screen.getByRole("link", { name: "Hermes setup guide" })).toHaveAttribute("href", HOST_SETUP_GUIDES.hermes);
	await user.click(screen.getByRole("tab", { name: "Other tools" }));
	await user.click(screen.getByRole("button", { name: "Copy install the agent skill" }));
	expect(copy).toHaveBeenLastCalledWith(SKILL_INSTALL_COMMAND);
	expect(notifications.success).toHaveBeenCalledTimes(8);
	expect(replace).not.toHaveBeenCalled();
});

test("keeps commands selectable when clipboard permission is denied", async () => {
	const user = userEvent.setup();
	vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied"));
	render(<CLISetup destination="/dashboard/agents" />);
	await user.click(screen.getByRole("button", { name: "Copy install the cli" }));
	expect(notifications.error).toHaveBeenCalledWith("Couldn't copy. Select the command and copy it manually.");
	expect(notifications.success).not.toHaveBeenCalled();
	expect(screen.getByRole("button", { name: "Copy install the cli" })).toHaveTextContent(CLI_INSTALL_COMMAND);
});

test.each(["Continue", "Set up later"])("%s preserves the original destination", async (name) => {
	const user = userEvent.setup();
	render(<CLISetup destination="/invitations/invite-123" />);
	await user.click(screen.getByRole("button", { name }));
	expect(replace).toHaveBeenCalledWith("/invitations/invite-123");
});

test("copies commands with the keyboard", async () => {
	const user = userEvent.setup();
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
	render(<CLISetup destination="/dashboard/agents" />);
	screen.getByRole("button", { name: "Copy sign in" }).focus();
	await user.keyboard("{Enter}");
	expect(copy).toHaveBeenCalledWith(CLI_LOGIN_COMMAND);
	expect(notifications.success).toHaveBeenCalledWith("Command copied");
});

test("highlights shell and PowerShell commands with theme-aware tokens", async () => {
	const user = userEvent.setup();
	render(<CLISetup destination="/dashboard" />);
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Copy install the cli" }).querySelector('span[style*="--shiki-dark"]'),
		).not.toBeNull(),
	);
	await user.click(screen.getByRole("tab", { name: "Windows" }));
	await waitFor(() =>
		expect(
			screen
				.getByRole("button", { name: "Copy install with powershell" })
				.querySelector('span[style*="--shiki-light"]'),
		).not.toBeNull(),
	);
});

test("Windows directs native setup to WSL and hides Unix plugin commands", async () => {
	const user = userEvent.setup();
	render(<CLISetup destination="/dashboard" />);
	await user.click(screen.getByRole("tab", { name: "Codex" }));
	await user.click(screen.getByRole("tab", { name: "Windows" }));
	expect(screen.getByText(/Messaging in Codex, Claude Code, Pi, and Hermes requires WSL/)).toBeVisible();
	expect(screen.queryByRole("button", { name: "Copy install the plugin" })).not.toBeInTheDocument();
	expect(screen.queryByRole("tab", { name: "Pi" })).not.toBeInTheDocument();
	await user.click(screen.getByRole("tab", { name: "macOS / Linux" }));
	expect(screen.getByRole("link", { name: "Claude Code setup guide" })).toBeVisible();
	await user.click(screen.getByRole("tab", { name: "Windows" }));
	expect(screen.queryByRole("tab", { name: "Pi" })).not.toBeInTheDocument();
});
