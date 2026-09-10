import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PendingInvitations } from "@/components/organizations/pending-invitations";

// The real authClient routes requests through the sentinel plugin (proof-of-work,
// identify pings), which makes stubbing global fetch unreliable. Mocking the
// client module asserts the exact organization.* calls the component makes.
const { inviteMemberMock, cancelInvitationMock } = vi.hoisted(() => ({
	inviteMemberMock: vi.fn(),
	cancelInvitationMock: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		organization: {
			inviteMember: inviteMemberMock,
			cancelInvitation: cancelInvitationMock,
		},
	},
}));

const ORG_ID = "org-1";

const expiresAt = new Date("2026-06-16T00:00:00.000Z");

const formattedExpiry = expiresAt.toLocaleDateString(undefined, {
	month: "short",
	day: "numeric",
	year: "numeric",
});

const invitation = {
	id: "inv-1",
	email: "colleague@example.com",
	role: "member",
	expiresAt,
};

afterEach(() => {
	inviteMemberMock.mockReset();
	cancelInvitationMock.mockReset();
});

describe("PendingInvitations", () => {
	test("renders invitation rows with role, expiry, and actions", () => {
		render(<PendingInvitations organizationId={ORG_ID} invitations={[invitation]} canManage isOwner />);

		expect(screen.getByText("colleague@example.com")).toBeInTheDocument();
		expect(screen.getByText("Member")).toBeInTheDocument();
		expect(screen.getByText(new RegExp(formattedExpiry))).toHaveTextContent(`Expires ${formattedExpiry}`);
		expect(screen.getByRole("button", { name: /resend invitation/i })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /cancel invitation/i })).toBeInTheDocument();
	});

	test("resend re-invites the same email and role with resend: true", async () => {
		const onChanged = vi.fn();
		inviteMemberMock.mockResolvedValue({ data: { id: "inv-1" }, error: null });

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<PendingInvitations
				organizationId={ORG_ID}
				invitations={[invitation]}
				canManage
				isOwner
				onChanged={onChanged}
			/>,
		);

		await user.click(screen.getByRole("button", { name: /resend invitation/i }));

		await waitFor(() => {
			expect(inviteMemberMock).toHaveBeenCalledWith({
				email: "colleague@example.com",
				role: "member",
				organizationId: ORG_ID,
				resend: true,
			});
		});
		await waitFor(() => {
			expect(onChanged).toHaveBeenCalled();
		});
		expect(cancelInvitationMock).not.toHaveBeenCalled();
	});

	test("cancel confirms and calls cancelInvitation", async () => {
		const onChanged = vi.fn();
		cancelInvitationMock.mockResolvedValue({ data: { id: "inv-1" }, error: null });

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<PendingInvitations
				organizationId={ORG_ID}
				invitations={[invitation]}
				canManage
				isOwner
				onChanged={onChanged}
			/>,
		);

		await user.click(screen.getByRole("button", { name: /cancel invitation/i }));
		const dialog = await screen.findByRole("alertdialog");
		await user.click(within(dialog).getByRole("button", { name: "Cancel Invitation" }));

		await waitFor(() => {
			expect(cancelInvitationMock).toHaveBeenCalledWith({ invitationId: "inv-1" });
		});
		await waitFor(() => {
			expect(onChanged).toHaveBeenCalled();
		});
	});

	test("keeps owner invitation actions owner-only and renders composite roles", () => {
		render(
			<PendingInvitations
				organizationId={ORG_ID}
				invitations={[
					invitation,
					{ ...invitation, id: "inv-owner", email: "owner@example.com", role: "owner, admin" },
				]}
				canManage
				isOwner={false}
			/>,
		);

		const memberRow = screen.getByText("colleague@example.com").closest("tr");
		const ownerRow = screen.getByText("owner@example.com").closest("tr");
		expect(memberRow).not.toBeNull();
		expect(ownerRow).not.toBeNull();
		expect(within(memberRow as HTMLElement).getByRole("button", { name: /resend invitation/i })).toBeInTheDocument();
		expect(within(ownerRow as HTMLElement).getByText("Owner")).toBeInTheDocument();
		expect(within(ownerRow as HTMLElement).getByText("Admin")).toBeInTheDocument();
		expect(
			within(ownerRow as HTMLElement).queryByRole("button", { name: /resend invitation/i }),
		).not.toBeInTheDocument();
		expect(
			within(ownerRow as HTMLElement).queryByRole("button", { name: /cancel invitation/i }),
		).not.toBeInTheDocument();
	});

	test("does not expose invitation actions without management authority", () => {
		render(
			<PendingInvitations organizationId={ORG_ID} invitations={[invitation]} canManage={false} isOwner={false} />,
		);

		expect(screen.queryByRole("button", { name: /resend invitation/i })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /cancel invitation/i })).not.toBeInTheDocument();
	});
});
