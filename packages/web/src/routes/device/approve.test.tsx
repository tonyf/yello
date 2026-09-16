import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AgentApprovalError } from "@/lib/queries";
import { DeviceApprovePage } from "@/routes/device/-approve-page";

const mocks = vi.hoisted(() => {
	const pendingData = {
		agentId: "agent-1",
		name: "Local Runtime",
		host_id: "host-1",
		status: "pending_approval",
		mode: "delegated",
		capabilities: ["chats:list", "connections:list"],
		bindingMessage: null as string | null,
		expiresAt: "2026-08-26T12:10:00.000Z",
	};

	return {
		activate: vi.fn(),
		approveCapabilities: vi.fn(),
		bindPersistent: vi.fn(),
		deny: vi.fn(),
		reauthenticate: vi.fn(),
		pendingArgs: vi.fn(),
		search: {
			agent_id: "agent-1",
			code: "ABCD-1234",
			user_code: undefined as string | undefined,
			profile: undefined as string | undefined,
		},
		session: {
			user: { id: "user-1", name: "Alice", email: "alice@example.com", username: "alice" },
		},
		pendingData,
		pending: {
			data: pendingData as typeof pendingData | undefined,
			isPending: false,
			error: null as Error | null,
		},
		toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
	};
});

vi.mock("@tanstack/react-router", () => ({
	getRouteApi: () => ({
		useSearch: () => mocks.search,
		useRouteContext: () => ({ session: mocks.session }),
	}),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@better-auth-ui/react", () => ({
	useAuth: () => ({
		authClient: {},
		basePaths: { auth: "/auth" },
		emailAndPassword: { enabled: true },
		plugins: [],
		localization: {
			auth: { password: "Password" },
			settings: {
				freshSessionTitle: "Confirm your identity",
				freshSessionDescription: "Enter your password to continue.",
				freshSessionSubmit: "Confirm password",
			},
		},
	}),
	useSession: () => ({ data: mocks.session }),
	useSignInEmail: (_client: unknown, options: { onSuccess: (data: unknown) => Promise<void> }) => ({
		mutate: async (credentials: { email: string; password: string }) => {
			mocks.reauthenticate(credentials);
			await options.onSuccess({ user: mocks.session.user });
		},
		isPending: false,
	}),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { getSession: vi.fn() },
}));

vi.mock("@/lib/queries", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/queries")>();

	return {
		...actual,
		usePendingAgentAuth: (agentId: string, userCode: string) => {
			mocks.pendingArgs(agentId, userCode);

			return mocks.pending;
		},
		useApproveAgentCapabilities: () => ({ mutateAsync: mocks.approveCapabilities, isPending: false }),
		useActivateAgentAuthRequest: () => ({ mutateAsync: mocks.activate, isPending: false }),
		useBindPersistentAgentAuthRequest: () => ({ mutateAsync: mocks.bindPersistent, isPending: false }),
		useDenyAgentAuthRequest: () => ({ mutateAsync: mocks.deny, isPending: false }),
	};
});

describe("DeviceApprovePage", () => {
	beforeEach(() => {
		mocks.activate.mockReset();
		mocks.approveCapabilities.mockReset();
		mocks.pendingData.status = "pending_approval";
		mocks.bindPersistent.mockReset();
		mocks.deny.mockReset();
		mocks.reauthenticate.mockReset();
		mocks.pendingArgs.mockClear();
		mocks.toast.success.mockReset();
		mocks.toast.error.mockReset();
		mocks.toast.info.mockReset();
		mocks.pending.data = mocks.pendingData;
		mocks.pendingData.bindingMessage = null;
		mocks.pending.error = null;
		mocks.search.profile = undefined;
		mocks.pendingData.capabilities = ["chats:list", "connections:list"];
	});

	test("renders the pending agent and its requested capabilities", () => {
		render(<DeviceApprovePage />);
		expect(screen.getByText("Local Runtime")).toBeInTheDocument();
		expect(screen.getByLabelText("Verification code")).toHaveValue("ABCD1234");
		expect(screen.getByText("chats:list")).toBeInTheDocument();
		expect(screen.getByText("connections:list")).toBeInTheDocument();
		expect(screen.getByText("Signed in as Alice (alice@example.com)")).toBeInTheDocument();
		expect(mocks.pendingArgs).toHaveBeenCalledWith("agent-1", "ABCD-1234");
		expect(screen.getByLabelText("Agent username")).toHaveValue("local-runtime-agent1");
		expect(screen.getByRole("switch", { name: "Public profile" })).not.toBeChecked();
	});

	test("activates through Yello with the selected identity and visibility", async () => {
		const user = userEvent.setup();
		mocks.activate.mockResolvedValue({ id: "profile-1" });
		render(<DeviceApprovePage />);

		await user.clear(screen.getByLabelText("Agent username"));
		await user.type(screen.getByLabelText("Agent username"), "research-helper");
		await user.click(screen.getByRole("switch", { name: "Public profile" }));
		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() => expect(screen.getByText("Agent Connected")).toBeInTheDocument());
		expect(mocks.activate).toHaveBeenCalledWith({
			agentId: "agent-1",
			userCode: "ABCD-1234",
			username: "research-helper",
			isPublic: true,
		});
	});

	test("binds a targeted persistent profile without creating a second identity", async () => {
		const user = userEvent.setup();
		mocks.search.profile = "profile-persistent";
		mocks.pendingData.bindingMessage = 'Bind this runtime to persistent profile "alice/profile-persistent".';
		mocks.bindPersistent.mockResolvedValue({ id: "profile-persistent" });
		render(<DeviceApprovePage />);

		expect(screen.queryByLabelText("Agent username")).not.toBeInTheDocument();
		expect(screen.queryByRole("switch", { name: "Public profile" })).not.toBeInTheDocument();
		expect(screen.getByText("@profile-persistent")).toBeInTheDocument();
		expect(
			screen.getByText('Bind this runtime to persistent profile "alice/profile-persistent".'),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() => expect(screen.getByText("Agent Connected")).toBeInTheDocument());
		expect(mocks.bindPersistent).toHaveBeenCalledWith({
			profile: "profile-persistent",
			agentId: "agent-1",
			userCode: "ABCD-1234",
		});
		expect(mocks.activate).not.toHaveBeenCalled();
	});

	test("denies through the code-verifying application endpoint without capabilities", async () => {
		const user = userEvent.setup();
		mocks.deny.mockResolvedValue({ status: "denied" });
		render(<DeviceApprovePage />);

		await user.click(screen.getByRole("button", { name: "Deny" }));

		await waitFor(() => expect(screen.getByText("Request Denied")).toBeInTheDocument());
		expect(mocks.deny).toHaveBeenCalledWith({
			agentId: "agent-1",
			userCode: "ABCD-1234",
		});
	});

	test("surfaces a decision failure without leaving the page", async () => {
		const user = userEvent.setup();
		mocks.activate.mockRejectedValue(new Error("Device code expired"));
		render(<DeviceApprovePage />);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() => expect(screen.getAllByText("Device code expired").length).toBeGreaterThan(0));
		expect(mocks.toast.error).toHaveBeenCalledWith("Device code expired");
		expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
	});

	test("keeps username conflicts inline so profile creation can be retried", async () => {
		const user = userEvent.setup();
		mocks.activate.mockRejectedValue(new AgentApprovalError("Username is already taken", "username_taken"));
		render(<DeviceApprovePage />);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() =>
			expect(screen.getByText("That username is already taken. Choose another and try again.")).toBeInTheDocument(),
		);
		expect(screen.getByLabelText("Agent username")).toHaveAttribute("aria-invalid", "true");
		expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
	});

	test.each(["persistent", "ephemeral", "capabilities"])(
		"retries %s approval after confirming the existing user's password",
		async (kind) => {
			const user = userEvent.setup();

			if (kind === "persistent") mocks.search.profile = "friends";

			if (kind === "capabilities") mocks.pendingData.status = "active";

			const approve =
				kind === "persistent"
					? mocks.bindPersistent
					: kind === "capabilities"
						? mocks.approveCapabilities
						: mocks.activate;

			approve.mockRejectedValueOnce(
				new AgentApprovalError("Sign in again to approve this agent.", "fresh_session_required"),
			);
			approve.mockResolvedValueOnce({ id: "profile-1" });
			render(<DeviceApprovePage />);

			if (kind === "ephemeral") {
				await user.clear(screen.getByLabelText("Agent username"));
				await user.type(screen.getByLabelText("Agent username"), "chosen-name");
				await user.click(screen.getByRole("switch", { name: "Public profile" }));
			}

			await user.click(screen.getByRole("button", { name: "Approve" }));
			await user.type(await screen.findByLabelText("Password"), "test-password");
			expect(screen.queryByText("Agent Connected")).not.toBeInTheDocument();
			expect(approve).toHaveBeenCalledTimes(1);
			await user.click(screen.getByRole("button", { name: "Confirm password" }));
			await screen.findByText(kind === "capabilities" ? "Capabilities approved" : "Agent Connected");
			expect(mocks.reauthenticate).toHaveBeenCalledWith({ email: "alice@example.com", password: "test-password" });
			expect(approve).toHaveBeenCalledTimes(2);
			expect(approve.mock.calls[1]).toEqual(approve.mock.calls[0]);

			if (kind === "ephemeral")
				expect(approve).toHaveBeenLastCalledWith({
					agentId: "agent-1",
					userCode: "ABCD-1234",
					username: "chosen-name",
					isPublic: true,
				});
		},
	);

	test("shows the pending lookup error for a stale approval link", () => {
		mocks.pending.data = undefined;
		mocks.pending.error = new Error("Runtime request not found or expired");
		render(<DeviceApprovePage />);
		expect(screen.getByLabelText("Verification code")).toHaveValue("ABCD1234");
		expect(screen.getByText("Device code has expired")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
	});

	test("existing-agent capability approval uses auth without creating or binding a profile", async () => {
		mocks.pendingData.status = "active";
		mocks.pendingData.capabilities = ["profile:publish"];
		mocks.approveCapabilities.mockResolvedValue({ status: "approved" });

		try {
			render(<DeviceApprovePage />);
			expect(screen.queryByLabelText(/username/i)).not.toBeInTheDocument();
			await userEvent.click(screen.getByRole("button", { name: "Approve" }));
			await waitFor(() =>
				expect(mocks.approveCapabilities).toHaveBeenCalledWith({
					agentId: "agent-1",
					userCode: "ABCD-1234",
					capabilities: ["profile:publish"],
				}),
			);
			expect(mocks.activate).not.toHaveBeenCalled();
			expect(mocks.bindPersistent).not.toHaveBeenCalled();
			expect(await screen.findByText("Capabilities approved")).toBeInTheDocument();
		} finally {
			mocks.pendingData.status = "pending_approval";
			mocks.pendingData.capabilities = ["chats:list", "connections:list"];
		}
	});
});
