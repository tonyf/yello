import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Route } from "@/routes/device/authorize";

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
	createFileRoute: () => (options: object) => ({
		options,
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

const DeviceAuthorizePage = Route.options.component as ComponentType;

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
});
