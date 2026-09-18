import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	session: { user: { name: "Alice", username: "alice" } } as { user: { name: string; username?: string } } | undefined,
	invalidateQueries: vi.fn(),
	toastSuccess: vi.fn(),
	updateUser: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: mocks.session }) },
}));

vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}));

vi.mock("@/lib/queries", () => ({
	queryKeys: { profiles: { all: () => ["profiles"] } },
}));

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: mocks.toastSuccess },
}));

vi.mock("@better-auth-ui/react", () => ({
	useAuth: () => ({
		additionalFields: [{ name: "username", type: "string", label: "Username", required: true }],
		authClient: {},
		avatar: { enabled: true },
		profile: { name: true },
		localization: {
			auth: { name: "Name", fieldRequired: "Required" },
			errors: { default: "Unable to save." },
			settings: {
				profileUpdatedSuccess: "Profile updated",
				saveChanges: "Save changes",
				userProfile: "Profile",
			},
		},
	}),
	useSession: () => ({ data: { user: { name: "Alice" } } }),
	useUpdateUser: (_authClient: unknown, options: { onSuccess: () => void }) => {
		const [isPending, setPending] = useState(false);

		return {
			isPending,
			mutateAsync: async (values: unknown) => {
				setPending(true);

				try {
					await mocks.updateUser(values);
					options.onSuccess();
				} finally {
					setPending(false);
				}
			},
		};
	},
}));

vi.mock("./change-avatar", () => ({ ChangeAvatar: () => null }));

const { UserProfile } = await import("./user-profile");

beforeEach(() => {
	vi.clearAllMocks();
	mocks.session = { user: { name: "Alice", username: "alice" } };
	mocks.invalidateQueries.mockResolvedValue(undefined);
	mocks.updateUser.mockReset().mockResolvedValue(undefined);
});

describe("UserProfile", () => {
	test("invalidates public profiles after saving", async () => {
		const user = userEvent.setup();
		render(<UserProfile />);

		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), "Alice Updated");
		await user.click(screen.getByRole("button", { name: "Save changes" }));

		expect(mocks.updateUser).toHaveBeenCalledWith({ name: "Alice Updated", username: "alice" });
		await waitFor(() =>
			expect(mocks.invalidateQueries).toHaveBeenCalledWith({
				queryKey: ["profiles"],
			}),
		);
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Profile updated");
	});

	test("prefills the live username even when the auth UI session cache lacks it", () => {
		const { rerender } = render(<UserProfile />);
		expect(screen.getByLabelText("Username")).toHaveValue("alice");
		mocks.session = { user: { name: "Alice", username: "alice-updated" } };
		rerender(<UserProfile />);
		expect(screen.getByLabelText("Username")).toHaveValue("alice-updated");
	});
	test("loads a delayed username and preserves edits during an unchanged session refresh", async () => {
		const user = userEvent.setup();
		mocks.session = undefined;
		const { rerender } = render(<UserProfile />);
		expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
		mocks.session = { user: { name: "Alice" } };
		rerender(<UserProfile />);
		expect(screen.getByLabelText("Username")).toHaveValue("");
		mocks.session = { user: { name: "Alice", username: "alice" } };
		rerender(<UserProfile />);
		expect(screen.getByLabelText("Username")).toHaveValue("alice");
		await user.clear(screen.getByLabelText("Username"));
		await user.type(screen.getByLabelText("Username"), "alice-draft");
		mocks.session = { user: { name: "Alice", username: "alice" } };
		rerender(<UserProfile />);
		expect(screen.getByLabelText("Username")).toHaveValue("alice-draft");
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.updateUser).toHaveBeenCalledWith({ name: "Alice", username: "alice-draft" });
	});

	test("preserves unsaved fields and avoids success effects after a rejected save", async () => {
		const user = userEvent.setup();
		let reject!: (error: Error) => void;
		mocks.updateUser.mockReturnValueOnce(
			new Promise((_done, fail) => {
				reject = fail;
			}),
		);
		render(<UserProfile />);
		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), "Alice Draft");
		await user.clear(screen.getByLabelText("Username"));
		await user.type(screen.getByLabelText("Username"), "alice-draft");
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(screen.getByRole("button", { name: /Save changes/ })).toBeDisabled();
		await act(async () => reject(new Error("Username already taken")));
		expect(screen.getByLabelText("Name")).toHaveValue("Alice Draft");
		expect(screen.getByLabelText("Username")).toHaveValue("alice-draft");
		expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
		expect(mocks.toastSuccess).not.toHaveBeenCalled();
		expect(mocks.invalidateQueries).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.updateUser).toHaveBeenLastCalledWith({ name: "Alice Draft", username: "alice-draft" });
		await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledOnce());
	});
});
