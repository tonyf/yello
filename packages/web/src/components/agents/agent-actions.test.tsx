import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AgentActions } from "./agent-actions";
import { AgentsTable } from "./agents-table";
import { EditAgentDialog, type EditableAgent } from "./edit-agent-dialog";
import type { Scope } from "./types";

const mocks = vi.hoisted(() => ({
	update: vi.fn(),
	remove: vi.fn(),
	updateHook: vi.fn(),
	deleteHook: vi.fn(),
	refetch: vi.fn(),
	scopes: [] as Scope[],
	scopesPending: false,
	scopesError: false,
}));

vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "viewer" } } }) } }));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, params }: { children: React.ReactNode; params: { agentId: string } }) => (
		<a href={`/dashboard/agents/${params.agentId}`}>{children}</a>
	),
}));

vi.mock("@/lib/queries", () => ({
	useUpdateAgent: (agentId: string, viewerId?: string) => {
		mocks.updateHook(agentId, viewerId);

		return { mutateAsync: mocks.update, isPending: false };
	},
	useDeleteAgent: (agentId: string, viewerId?: string) => {
		mocks.deleteHook(agentId, viewerId);

		return { mutateAsync: mocks.remove, isPending: false };
	},
	useMeScopes: () => ({
		data: { scopes: mocks.scopes },
		isPending: mocks.scopesPending,
		isError: mocks.scopesError,
		refetch: mocks.refetch,
	}),
}));

const agent: EditableAgent = {
	agentId: "scout-id",
	name: "Scout",
	username: "scout",
	description: "Research topics",
	kind: "persistent",
	visibility: "private",
	organizationId: null,
	image: null,
	lastActiveAt: null,
	hasActiveRuntime: true,
	origin: null,
};

const organization: Scope = {
	type: "organization",
	id: "org-member",
	name: "Member Org",
	slug: "member",
	role: "member",
	canManage: false,
	teams: [],
	logo: null,
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.scopes = [organization];
	mocks.scopesPending = false;
	mocks.scopesError = false;
	mocks.update.mockReset().mockResolvedValue({});
	mocks.remove.mockReset().mockResolvedValue(undefined);
});

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
	await user.click(within(screen.getByRole("radiogroup", { name: label })).getByRole("radio", { name: value }));
}

describe("EditAgentDialog", () => {
	test("saves trimmed fields, clears an empty description, and changes an active profile to ephemeral", async () => {
		const user = userEvent.setup();
		const close = vi.fn();
		render(<EditAgentDialog agent={agent} viewerId="viewer" onClose={close} />);
		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), " Scout Updated ");
		await user.clear(screen.getByLabelText("Username"));
		await user.type(screen.getByLabelText("Username"), " new-scout ");
		await user.clear(screen.getByLabelText("Description"));
		await choose(user, "Kind", "Ephemeral");
		expect(screen.getByText(/Revoking that runtime removes the profile and its conversations/)).toBeVisible();
		await choose(user, "Visibility", "Contacts");
		expect(screen.getByText("Your explicit and organization connections can access this agent.")).toBeVisible();
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.updateHook).toHaveBeenCalledWith("scout-id", "viewer");
		expect(mocks.update).toHaveBeenCalledWith({
			name: "Scout Updated",
			username: "new-scout",
			description: null,
			kind: "ephemeral",
			visibility: "public",
		});
		expect(close).toHaveBeenCalledOnce();
	});
	test("disables saving until a field changes and after changes are reverted", async () => {
		const user = userEvent.setup();
		const { rerender } = render(<EditAgentDialog agent={agent} onClose={vi.fn()} />);
		const save = screen.getByRole("button", { name: "Save changes" });
		expect(save).toBeDisabled();
		await user.type(screen.getByLabelText("Name"), " Updated");
		expect(save).toBeEnabled();
		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), " Scout ");
		expect(save).toBeDisabled();
		await choose(user, "Visibility", "Contacts");
		expect(save).toBeEnabled();
		await choose(user, "Visibility", "Private");
		expect(save).toBeDisabled();
		rerender(<EditAgentDialog agent={{ ...agent, name: "CLI name", visibility: "public" }} onClose={vi.fn()} />);
		expect(save).toBeDisabled();
		expect(mocks.update).not.toHaveBeenCalled();
	});
	test("preserves a description draft across a refresh and sends only that change", async () => {
		const user = userEvent.setup();
		const { rerender } = render(<EditAgentDialog agent={agent} onClose={vi.fn()} />);
		await user.clear(screen.getByLabelText("Description"));
		await user.type(screen.getByLabelText("Description"), " Updated research role ");
		rerender(
			<EditAgentDialog
				agent={{
					...agent,
					name: "Name changed in CLI",
					username: "cli-name",
					description: "Concurrent description",
					kind: "ephemeral",
					visibility: "public",
					organizationId: "org-member",
				}}
				onClose={vi.fn()}
			/>,
		);
		expect(screen.getByLabelText("Description")).toHaveValue(" Updated research role ");
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.update).toHaveBeenCalledWith({ description: "Updated research role" });
	});

	test("disables ephemeral conversion without an active runtime and explains why", () => {
		render(<EditAgentDialog agent={{ ...agent, hasActiveRuntime: false }} onClose={vi.fn()} />);
		expect(screen.getByRole("radio", { name: "Ephemeral" })).toBeDisabled();
		expect(screen.getByText(/Connect an active runtime before changing this profile to ephemeral/)).toBeVisible();
	});
	test("allows an ephemeral profile to become persistent even without active runtime metadata", async () => {
		const user = userEvent.setup();
		render(<EditAgentDialog agent={{ ...agent, kind: "ephemeral", hasActiveRuntime: false }} onClose={vi.fn()} />);
		expect(screen.getByRole("radio", { name: "Persistent" })).toBeEnabled();
		await choose(user, "Kind", "Persistent");
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.update).toHaveBeenCalledWith({ kind: "persistent" });
	});
	test("requires an organization for organization visibility and allows an ordinary membership", async () => {
		const user = userEvent.setup();
		render(<EditAgentDialog agent={agent} viewerId="viewer" onClose={vi.fn()} />);
		await choose(user, "Visibility", "Organization");
		expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
		await user.click(screen.getByRole("combobox", { name: "Organization" }));
		await user.click(screen.getByRole("option", { name: "Member Org" }));
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.update).toHaveBeenCalledWith({ visibility: "organization", organizationId: "org-member" });
	});
	test("preserves the existing organization scope when changing to private visibility", async () => {
		const user = userEvent.setup();
		render(
			<EditAgentDialog
				agent={{ ...agent, visibility: "organization", organizationId: "org-member" }}
				onClose={vi.fn()}
			/>,
		);
		await choose(user, "Visibility", "Private");
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.update).toHaveBeenCalledWith({ visibility: "private" });
	});
	test("keeps drafts on failure, prevents dismissal and duplicate submission while pending, and retries", async () => {
		const user = userEvent.setup();
		const close = vi.fn();
		let reject!: (error: Error) => void;
		mocks.update.mockReturnValueOnce(
			new Promise((_resolve, fail) => {
				reject = fail;
			}),
		);
		const { rerender } = render(<EditAgentDialog agent={agent} onClose={close} />);
		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), "Draft name");
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(screen.getByLabelText("Name")).toBeDisabled();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: /Saving/ }));
		await user.keyboard("{Escape}");
		expect(close).not.toHaveBeenCalled();
		expect(mocks.update).toHaveBeenCalledOnce();
		await act(async () => reject(new Error("Username is taken")));
		expect(screen.getByRole("alert")).toHaveTextContent("Username is taken");
		rerender(<EditAgentDialog agent={{ ...agent, name: "Refetched old name" }} onClose={close} />);
		expect(screen.getByLabelText("Name")).toHaveValue("Draft name");
		expect(close).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.update).toHaveBeenCalledTimes(2);
		expect(mocks.update).toHaveBeenLastCalledWith({ name: "Draft name" });
		expect(close).toHaveBeenCalledOnce();
	});
	test("blocks an empty name and a missing organization while scopes are loading or fail", async () => {
		const user = userEvent.setup();
		mocks.scopesPending = true;
		const { rerender } = render(<EditAgentDialog agent={agent} onClose={vi.fn()} />);
		await choose(user, "Visibility", "Organization");
		expect(screen.getByRole("combobox", { name: "Organization" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
		mocks.scopesPending = false;
		mocks.scopesError = true;
		rerender(<EditAgentDialog agent={agent} onClose={vi.fn()} />);
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.refetch).toHaveBeenCalledOnce();
		await choose(user, "Visibility", "Private");
		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), "   ");
		expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
		expect(mocks.update).not.toHaveBeenCalled();
	});
});

describe("AgentActions", () => {
	function inventoryLayout(initial: string) {
		const layouts = [screen.getByRole("list"), screen.getByRole("table")];

		for (const layout of layouts) {
			const button = within(layout).getByRole("button", { name: "Actions for Scout" });
			vi.spyOn(button, "getClientRects").mockImplementation(
				() => (layout.hidden ? [] : [new DOMRect()]) as unknown as DOMRectList,
			);
		}

		const show = (role: string) => {
			for (const layout of layouts)
				layout.hidden = layout.tagName.toLowerCase() !== (role === "list" ? "ul" : "table");
		};

		show(initial);

		return show;
	}

	test.each(["list", "table"])("opens accessible edit and delete actions in the %s inventory", async (role) => {
		const user = userEvent.setup();
		render(<AgentsTable agents={[agent]} ownerHandle="alice" />);
		inventoryLayout(role);
		const inventory = within(screen.getByRole(role));
		expect(inventory.getByRole("link")).toHaveAttribute("href", "/dashboard/agents/scout-id");
		const trigger = inventory.getByRole("button", { name: "Actions for Scout" });
		await user.click(trigger);
		await user.click(screen.getByRole("menuitem", { name: "Edit agent" }));
		expect(screen.getByRole("dialog", { name: "Edit agent" })).toBeVisible();
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(trigger).toHaveFocus());
		await user.click(trigger);
		await user.click(screen.getByRole("menuitem", { name: "Delete agent" }));
		expect(screen.getByRole("alertdialog", { name: "Delete Scout?" })).toBeVisible();
		expect(mocks.remove).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(mocks.remove).not.toHaveBeenCalled();
	});
	test.each([
		["list", "table", "Edit agent"],
		["table", "list", "Edit agent"],
		["list", "table", "Delete agent"],
		["table", "list", "Delete agent"],
	])("restores focus from %s to %s after resizing with %s open", async (from, to, action) => {
		const user = userEvent.setup();
		render(<AgentsTable agents={[agent]} ownerHandle="alice" />);
		const show = inventoryLayout(from);
		await user.click(screen.getByRole("button", { name: "Actions for Scout" }));
		await user.click(screen.getByRole("menuitem", { name: action }));

		if (action === "Edit agent") {
			await user.clear(screen.getByRole("textbox", { name: "Name" }));
			await user.type(screen.getByRole("textbox", { name: "Name" }), "Unsaved name");
		}

		show(to);

		if (action === "Edit agent") expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Unsaved name");
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Scout" })).toHaveFocus());
		expect(mocks.update).not.toHaveBeenCalled();
		expect(mocks.remove).not.toHaveBeenCalled();
	});
	test.each([
		["list", "table"],
		["table", "list"],
	])("restores menu focus after resizing from %s to %s", async (from, to) => {
		const user = userEvent.setup();
		render(<AgentsTable agents={[agent]} ownerHandle="alice" />);
		const show = inventoryLayout(from);
		await user.click(screen.getByRole("button", { name: "Actions for Scout" }));
		show(to);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Scout" })).toHaveFocus());
	});
	test("confirms deletion effects, keeps the dialog on failure, then completes only on successful retry", async () => {
		const user = userEvent.setup();
		const deleted = vi.fn();
		let reject!: (error: Error) => void;
		mocks.remove.mockReturnValueOnce(
			new Promise((_resolve, fail) => {
				reject = fail;
			}),
		);
		render(<AgentActions agent={agent} onDeleted={deleted} />);
		await user.click(screen.getByRole("button", { name: "Actions for Scout" }));
		await user.click(screen.getByRole("menuitem", { name: "Delete agent" }));
		const dialog = screen.getByRole("alertdialog");
		expect(dialog).toHaveTextContent("profile and its conversations");
		expect(dialog).toHaveTextContent("runtime access is revoked");
		expect(dialog).toHaveTextContent("Swarms are kept");
		expect(dialog).toHaveTextContent("memberships are removed");
		await user.click(screen.getByRole("button", { name: "Delete agent" }));
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: /Deleting/ }));
		await user.keyboard("{Escape}");
		expect(dialog).toBeVisible();
		expect(mocks.remove).toHaveBeenCalledOnce();
		expect(deleted).not.toHaveBeenCalled();
		await act(async () => reject(new Error("Could not revoke runtime")));
		expect(screen.getByRole("alert")).toHaveTextContent("Could not revoke runtime");
		await user.click(screen.getByRole("button", { name: "Delete agent" }));
		expect(mocks.deleteHook).toHaveBeenCalledWith("scout-id", "viewer");
		expect(mocks.remove).toHaveBeenCalledTimes(2);
		expect(deleted).toHaveBeenCalledOnce();
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
	});
});
