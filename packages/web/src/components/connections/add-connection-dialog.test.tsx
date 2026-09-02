import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	profile: vi.fn(),
	request: vi.fn().mockResolvedValue({}),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: null }) },
}));

vi.mock("@/lib/discovery-queries", () => ({
	useCreateDiscoveryConnectionRequest: () => ({
		isPending: false,
		mutateAsync: mocks.request,
	}),
}));

vi.mock("@/lib/queries", () => ({
	useProfile: (...args: unknown[]) => {
		mocks.profile(...args);
		return {
			data:
				args[0] === "alice"
					? {
							profile: { userId: "alice-id", name: "Alice Example", username: "alice", image: null },
							agents: [],
						}
					: undefined,
			isError: false,
			isFetching: false,
			// Disabled React Query queries are pending until they have data, even while idle.
			isPending: true,
		};
	},
}));

const { AddConnectionDialog } = await import("./add-connection-dialog");

describe("AddConnectionDialog", () => {
	test("does not show a lookup in progress before a handle is submitted", () => {
		render(<AddConnectionDialog onOpenChange={() => undefined} open />);

		const lookup = screen.getByRole("button", { name: "Look up" });
		expect(lookup).toBeDisabled();
		expect(screen.queryByRole("status", { name: "Loading" })).not.toBeInTheDocument();
	});

	test("shows the handle prefix without requiring it in the input", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={() => undefined} open />);

		expect(screen.getByText("@")).toBeInTheDocument();
		const input = screen.getByLabelText(/Yello handle/);
		expect(input).toHaveAttribute("placeholder", "person");

		await user.type(input, "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));

		expect(mocks.profile).toHaveBeenLastCalledWith("alice", { enabled: true, viewerId: undefined });
	});

	test("closes after sending a connection request", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<AddConnectionDialog onOpenChange={onOpenChange} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));

		expect(mocks.request).toHaveBeenCalledWith({ username: "alice" });
		await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
	});
});
