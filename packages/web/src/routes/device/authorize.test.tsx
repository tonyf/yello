import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DeviceAuthorizePage } from "@/routes/device/authorize";

const mocks = vi.hoisted(() => {
	const device = Object.assign(vi.fn(), { approve: vi.fn(), deny: vi.fn() });

	return {
		device,
		search: { user_code: "HUMN-CODE" as string | undefined },
		session: { user: { id: "user-1", name: "Alice", email: "alice@example.com" } },
		toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
	};
});

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({
		useSearch: () => mocks.search,
		useRouteContext: () => ({ session: mocks.session }),
	}),
	redirect: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		getSession: vi.fn(),
		device: mocks.device,
	},
}));

describe("DeviceAuthorizePage", () => {
	beforeEach(() => {
		mocks.device.mockReset();
		mocks.device.approve.mockReset();
		mocks.device.deny.mockReset();
		mocks.toast.success.mockReset();
		mocks.toast.error.mockReset();
		mocks.toast.info.mockReset();
		mocks.search.user_code = "HUMN-CODE";
		mocks.device.mockResolvedValue({
			data: { status: "pending", user_code: "HUMNCODE", client_id: "yello-cli", scope: null },
			error: null,
		});
	});

	test("shows the verified client, account, code, and security warning before approval", async () => {
		const user = userEvent.setup();
		mocks.device.approve.mockResolvedValue({ data: { success: true }, error: null });
		render(<DeviceAuthorizePage />);

		await waitFor(() => expect(screen.getByText("yello-cli")).toBeInTheDocument());
		expect(screen.getByLabelText("Device Code")).toHaveValue("HUMNCODE");
		expect(screen.getByText("Full human session")).toBeInTheDocument();
		expect(screen.getAllByText("alice@example.com").length).toBeGreaterThan(0);
		expect(screen.getByText("Confirm this request")).toBeInTheDocument();
		expect(screen.getByText(/Only approve if the code and client match/)).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Authorize" }));
		await waitFor(() => expect(screen.getByText("Device Authorized")).toBeInTheDocument());
		expect(mocks.device.approve).toHaveBeenCalledWith({ userCode: "HUMNCODE" });
	});

	test("denies only after the device request is verified", async () => {
		const user = userEvent.setup();
		mocks.device.deny.mockResolvedValue({ data: { success: true }, error: null });
		render(<DeviceAuthorizePage />);

		const deny = screen.getByRole("button", { name: "Deny" });
		expect(deny).toBeDisabled();
		await waitFor(() => expect(deny).toBeEnabled());
		await user.click(deny);

		await waitFor(() => expect(screen.getByText("Request Denied")).toBeInTheDocument());
		expect(mocks.device.deny).toHaveBeenCalledWith({ userCode: "HUMNCODE" });
	});
	test("waits for verification and requires re-verification after editing the code", async () => {
		const user = userEvent.setup();
		let resolve!: (value: unknown) => void;
		mocks.device.mockReturnValueOnce(
			new Promise((done) => {
				resolve = done;
			}),
		);
		render(<DeviceAuthorizePage />);
		expect(screen.getByRole("button", { name: /Loading\.\.\./ })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
		expect(mocks.device.approve).not.toHaveBeenCalled();
		await act(async () => resolve({ data: { status: "pending", client_id: "yello-cli" }, error: null }));
		expect(screen.getByRole("button", { name: "Authorize" })).toBeEnabled();
		await user.clear(screen.getByLabelText("Device Code"));
		await user.type(screen.getByLabelText("Device Code"), "NEXT-CODE");
		expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
		expect(screen.queryByRole("button", { name: "Authorize" })).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Continue" }));
		expect(mocks.device).toHaveBeenLastCalledWith({ query: { user_code: "NEXTCODE" } });
		expect(mocks.device.approve).not.toHaveBeenCalled();
		expect(await screen.findByRole("button", { name: "Authorize" })).toBeEnabled();
	});

	test.each(["success", "error"])(
		"ignores an old verification %s while the edited code is being verified",
		async (outcome) => {
			const user = userEvent.setup();
			let resolveOld!: (value: unknown) => void;
			let resolveNew!: (value: unknown) => void;
			mocks.device
				.mockReturnValueOnce(
					new Promise((done) => {
						resolveOld = done;
					}),
				)
				.mockReturnValueOnce(
					new Promise((done) => {
						resolveNew = done;
					}),
				);
			render(<DeviceAuthorizePage />);
			await user.clear(screen.getByLabelText("Device Code"));
			await user.type(screen.getByLabelText("Device Code"), "NEXT-CODE");
			await user.click(screen.getByRole("button", { name: "Continue" }));
			expect(mocks.device).toHaveBeenLastCalledWith({ query: { user_code: "NEXTCODE" } });
			await act(async () =>
				resolveOld(
					outcome === "success"
						? { data: { status: "pending", client_id: "old-client" }, error: null }
						: { data: null, error: { error_description: "Old code expired" } },
				),
			);
			expect(screen.getByLabelText("Device Code")).toHaveValue("NEXT-CODE");
			expect(screen.queryByText("old-client")).not.toBeInTheDocument();
			expect(screen.queryByText("Old code expired")).not.toBeInTheDocument();
			expect(mocks.toast.error).not.toHaveBeenCalled();
			expect(screen.queryByRole("button", { name: "Authorize" })).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: /Loading\.\.\./ })).toBeDisabled();
			expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
			await act(async () => resolveNew({ data: { status: "pending", client_id: "new-client" }, error: null }));
			expect(screen.getByText("new-client")).toBeInTheDocument();
			expect(screen.getByLabelText("Device Code")).toHaveValue("NEXTCODE");
			expect(mocks.device.approve).not.toHaveBeenCalled();
			mocks.device.approve.mockResolvedValue({ data: { success: true }, error: null });
			await user.click(screen.getByRole("button", { name: "Authorize" }));
			expect(mocks.device.approve).toHaveBeenCalledWith({ userCode: "NEXTCODE" });
		},
	);
	test.each(["Authorize", "Deny"])(
		"clears the previous URL request before allowing %s for a new code",
		async (action) => {
			const user = userEvent.setup();
			const page = render(<DeviceAuthorizePage />);
			await screen.findByText("yello-cli");
			let resolveNext!: (value: unknown) => void;
			mocks.device.mockReturnValueOnce(
				new Promise((resolve) => {
					resolveNext = resolve;
				}),
			);
			mocks.search.user_code = "NEXT-CODE";
			page.rerender(<DeviceAuthorizePage />);

			expect(screen.queryByText("yello-cli")).not.toBeInTheDocument();
			expect(screen.getByLabelText("Device Code")).toHaveValue("NEXTCODE");
			expect(screen.getByRole("button", { name: /Loading/ })).toBeDisabled();
			expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
			await user.click(screen.getByRole("button", { name: /Loading/ }));
			await user.click(screen.getByRole("button", { name: "Deny" }));
			expect(mocks.device.approve).not.toHaveBeenCalled();
			expect(mocks.device.deny).not.toHaveBeenCalled();

			await act(async () => resolveNext({ data: { status: "pending", client_id: "next-client" }, error: null }));
			expect(screen.getByText("next-client")).toBeInTheDocument();
			mocks.device.approve.mockResolvedValue({ data: { success: true }, error: null });
			mocks.device.deny.mockResolvedValue({ data: { success: true }, error: null });
			await user.click(screen.getByRole("button", { name: action }));
			expect(action === "Authorize" ? mocks.device.approve : mocks.device.deny).toHaveBeenCalledWith({
				userCode: "NEXTCODE",
			});
		},
	);

	test("clears an old error while a new URL code is loading and after it succeeds", async () => {
		mocks.device.mockResolvedValueOnce({ data: null, error: { error_description: "Previous code expired" } });
		const page = render(<DeviceAuthorizePage />);
		await screen.findByText("Previous code expired");
		let resolveNext!: (value: unknown) => void;
		mocks.device.mockReturnValueOnce(
			new Promise((resolve) => {
				resolveNext = resolve;
			}),
		);
		mocks.search.user_code = "NEXT-CODE";
		page.rerender(<DeviceAuthorizePage />);
		expect(screen.queryByText("Previous code expired")).not.toBeInTheDocument();
		expect(screen.queryByText("Unable to authorize device")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: /Loading/ })).toBeDisabled();
		await act(async () => resolveNext({ data: { status: "pending", client_id: "next-client" }, error: null }));
		expect(screen.getByText("next-client")).toBeInTheDocument();
		expect(screen.queryByText("Unable to authorize device")).not.toBeInTheDocument();
	});

	test("returns to an empty form when the URL code is removed", async () => {
		const page = render(<DeviceAuthorizePage />);
		await screen.findByText("yello-cli");
		mocks.search.user_code = undefined;
		page.rerender(<DeviceAuthorizePage />);
		expect(screen.getByLabelText("Device Code")).toHaveValue("");
		expect(screen.queryByText("yello-cli")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
	});
});
