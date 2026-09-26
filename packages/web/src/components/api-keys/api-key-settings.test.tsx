import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { ApiKeySettings } from "./api-key-settings";

const organizationId = "00000000-0000-4000-8000-000000000002";

const secret = `yello_${"k".repeat(64)}`;

const summary = {
	id: "00000000-0000-4000-8000-0000000000aa",
	name: "Nightly sync",
	start: "yello_AbCdEf",
	scopes: ["agents:read", "chats:read"],
	organizationId,
	lastUsedAt: null,
	expiresAt: null,
	createdAt: "2026-09-25T00:00:00.000Z",
};

const mocks = vi.hoisted(() => ({
	keys: vi.fn(),
	keysError: vi.fn(),
	refetchKeys: vi.fn(),
	create: vi.fn(),
	revoke: vi.fn(),
	copy: vi.fn(),
	organizations: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: { user: { id: "viewer" } } }) },
}));

vi.mock("@/lib/queries", () => ({
	useApiKeys: () => {
		const keys = mocks.keys();

		return {
			data: keys && { keys },
			error: mocks.keysError() ?? null,
			isPending: false,
			refetch: mocks.refetchKeys,
		};
	},
	useOrganizations: () => mocks.organizations(),
	useCreateApiKey: () => useMutation({ mutationFn: mocks.create }),
	useRevokeApiKey: () => useMutation({ mutationFn: mocks.revoke }),
}));

function renderSettings() {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<ApiKeySettings />
		</QueryClientProvider>,
	);
}

describe("ApiKeySettings", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.organizations.mockReturnValue({
			data: [{ id: organizationId, name: "Dream3D" }],
			isPending: false,
			isError: false,
		});
	});

	test("creates a scoped key and reveals the secret once", async () => {
		const user = userEvent.setup();
		mocks.keys.mockReturnValue([]);
		mocks.create.mockResolvedValue({ ...summary, key: secret });
		mocks.copy.mockResolvedValue(undefined);
		// user-event installs its own clipboard in setup(), so replace it afterwards.
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: mocks.copy } });
		renderSettings();

		expect(screen.getByText("No API keys")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "Create key" }));

		const dialog = screen.getByRole("dialog");
		const submit = within(dialog).getByRole("button", { name: "Create key" });
		expect(submit.hasAttribute("disabled")).toBe(true);

		await user.type(within(dialog).getByLabelText("Name"), "Nightly sync");
		await user.click(within(dialog).getByRole("checkbox", { name: "agents:read" }));
		await user.click(within(dialog).getByRole("checkbox", { name: "chats:read" }));
		await user.click(submit);

		await screen.findByRole("heading", { name: "Copy your API key" });
		expect(mocks.create.mock.calls[0]?.[0]).toEqual({
			name: "Nightly sync",
			scopes: ["agents:read", "chats:read"],
			organizationId: null,
			expiresInDays: null,
		});
		expect(screen.getByLabelText("Nightly sync")).toHaveProperty("value", secret);

		await user.click(screen.getByRole("button", { name: "Copy API key" }));
		expect(mocks.copy).toHaveBeenCalledWith(secret);

		await user.click(screen.getByRole("button", { name: "Done" }));
		await waitFor(() => expect(screen.queryByText(secret)).toBeNull());
	});

	test("stays open while creation is in flight and still reveals the secret", async () => {
		const user = userEvent.setup();
		mocks.keys.mockReturnValue([]);
		let resolve: (value: unknown) => void = () => undefined;
		mocks.create.mockReturnValue(new Promise((settle) => (resolve = settle)));
		renderSettings();

		await user.click(screen.getByRole("button", { name: "Create key" }));
		const dialog = screen.getByRole("dialog");
		await user.type(within(dialog).getByLabelText("Name"), "Nightly sync");
		await user.click(within(dialog).getByRole("checkbox", { name: "agents:read" }));
		await user.click(within(dialog).getByRole("button", { name: "Create key" }));

		await waitFor(() =>
			expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", true),
		);
		await user.keyboard("{Escape}");
		expect(screen.getByRole("dialog")).toBeTruthy();

		resolve({ ...summary, key: secret });
		await screen.findByRole("heading", { name: "Copy your API key" });
		expect(screen.getByLabelText("Nightly sync")).toHaveProperty("value", secret);
	});

	test("explains an organization lookup failure and retries it", async () => {
		const user = userEvent.setup();
		const refetch = vi.fn();
		mocks.keys.mockReturnValue([]);
		mocks.organizations.mockReturnValue({ data: undefined, isPending: false, isError: true, refetch });
		renderSettings();

		await user.click(screen.getByRole("button", { name: "Create key" }));

		expect(screen.getByRole("alert").textContent).toContain("Couldn't load your organizations");
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(refetch).toHaveBeenCalled();
	});

	test("tells a refused creation apart from one whose outcome is unknown", async () => {
		const user = userEvent.setup();
		mocks.keys.mockReturnValue([]);
		renderSettings();

		await user.click(screen.getByRole("button", { name: "Create key" }));
		const dialog = screen.getByRole("dialog");
		await user.type(within(dialog).getByLabelText("Name"), "Nightly sync");
		await user.click(within(dialog).getByRole("checkbox", { name: "agents:read" }));

		mocks.create.mockRejectedValueOnce(new ApiError("You are not a member of that organization", 404));
		await user.click(within(dialog).getByRole("button", { name: "Create key" }));
		expect((await within(dialog).findByRole("alert")).textContent).toContain("Couldn't create the key");

		mocks.create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
		await user.click(within(dialog).getByRole("button", { name: "Create key" }));
		await waitFor(() =>
			expect(within(dialog).getByRole("alert").textContent).toContain("The key may have been created"),
		);
	});

	test("keeps the revoke confirmation open while the revoke is in flight", async () => {
		const user = userEvent.setup();
		mocks.keys.mockReturnValue([summary]);
		let resolve: (value: unknown) => void = () => undefined;
		mocks.revoke.mockReturnValue(new Promise((settle) => (resolve = settle)));
		renderSettings();

		await user.click(screen.getByRole("button", { name: "Revoke Nightly sync (yello_AbCdEf…)" }));
		await user.click(await screen.findByRole("button", { name: "Revoke key" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Keep" })).toHaveProperty("disabled", true));
		await user.keyboard("{Escape}");
		expect(screen.getByRole("alertdialog")).toBeTruthy();

		resolve(undefined);
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	});

	test("lists keys without secrets and revokes after confirmation", async () => {
		const user = userEvent.setup();
		mocks.keys.mockReturnValue([summary]);
		mocks.revoke.mockResolvedValue(undefined);
		renderSettings();

		expect(screen.getByText("agents:read")).toBeTruthy();
		expect(screen.getByText("chats:read")).toBeTruthy();
		expect(screen.getByText(/Dream3D · Last used never · Expires never/)).toBeTruthy();
		expect(screen.getAllByRole("listitem").filter((item) => item.dataset.slot === "item")).toHaveLength(1);

		await user.click(screen.getByRole("button", { name: "Revoke Nightly sync (yello_AbCdEf…)" }));
		expect((await screen.findByRole("alertdialog")).textContent).toContain("starts with yello_AbCdEf…");
		await user.click(await screen.findByRole("button", { name: "Revoke key" }));

		await waitFor(() => expect(mocks.revoke.mock.calls[0]?.[0]).toBe(summary.id));
	});

	test("keeps every scope visible for auditing", () => {
		const scopes = [
			"agents:read",
			"agents:write",
			"chats:read",
			"chats:delete",
			"connections:read",
			"connections:write",
			"permissions:read",
			"activity:read",
		];

		mocks.keys.mockReturnValue([{ ...summary, scopes }]);
		renderSettings();

		const listed = within(screen.getByRole("list", { name: "Scopes" })).getAllByRole("listitem");
		expect(listed.map((item) => item.textContent)).toEqual(scopes);
	});

	test("identifies organization keys while the organization lookup loads or fails", () => {
		mocks.keys.mockReturnValue([summary]);
		mocks.organizations.mockReturnValue({ data: undefined, isPending: true, isError: false });
		const { unmount } = renderSettings();

		expect(screen.getByText(/Loading organization… · Last used never/)).toBeTruthy();
		unmount();

		mocks.organizations.mockReturnValue({ data: undefined, isPending: false, isError: true });
		renderSettings();

		expect(screen.getByText(organizationId).tagName).toBe("CODE");
	});

	test("keeps cached keys on screen when a refresh fails", async () => {
		const user = userEvent.setup();
		mocks.keys.mockReturnValue([summary]);
		mocks.keysError.mockReturnValue(new Error("Network error"));
		renderSettings();

		expect(screen.getByRole("alert").textContent).toContain("Couldn't refresh API keys");
		expect(screen.getByRole("button", { name: "Revoke Nightly sync (yello_AbCdEf…)" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Create key" })).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.refetchKeys).toHaveBeenCalled();
	});

	test("offers a retry when the key list fails to load", async () => {
		const user = userEvent.setup();
		mocks.keys.mockReturnValue(undefined);
		mocks.keysError.mockReturnValue(new Error("Network error"));
		renderSettings();

		expect(screen.getByRole("alert").textContent).toContain("Couldn't load API keys");
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.refetchKeys).toHaveBeenCalled();
	});
});
