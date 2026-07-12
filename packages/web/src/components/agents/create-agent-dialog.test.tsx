import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { Scope } from "@/components/agents/types";
import { CreateAgentDialog } from "./create-agent-dialog";

const { createAgentMock, navigateMock, toastErrorMock } = vi.hoisted(() => ({
	createAgentMock: vi.fn(),
	navigateMock: vi.fn(),
	toastErrorMock: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ navigate: navigateMock }),
}));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: toastErrorMock,
	},
}));

vi.mock("@/lib/queries", () => ({
	isApiRequestError: (error: unknown, status?: number) =>
		typeof error === "object" &&
		error !== null &&
		"status" in error &&
		typeof (error as { status?: unknown }).status === "number" &&
		(status === undefined || (error as { status: number }).status === status),
	useCreateAgent: () => ({ mutateAsync: createAgentMock }),
	useCreateEnrollmentKey: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useEnrollmentKeys: () => ({ data: [] }),
	useGeneratedUsername: () => ({ data: "ops-bot" }),
	useRevokeEnrollmentKey: () => ({ mutateAsync: vi.fn() }),
}));

const scopes: Scope[] = [
	{ type: "personal" },
	{
		type: "organization",
		id: "org-1",
		slug: "acme",
		name: "Acme",
		logo: null,
		role: "admin",
		canManage: true,
		teams: [{ id: "team-1", name: "Platform" }],
	},
];

const unmanagedOrganization: Scope = {
	type: "organization",
	id: "org-2",
	slug: "other",
	name: "Other",
	logo: null,
	role: "member",
	canManage: false,
	teams: [],
};

describe("CreateAgentDialog", () => {
	test("does not offer organizations the user cannot manage", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(
			<CreateAgentDialog
				open
				onOpenChange={vi.fn()}
				scopes={[...scopes, unmanagedOrganization]}
				userHandle="tony"
			/>,
		);

		await user.click(screen.getByRole("combobox", { name: "Scope" }));

		expect(screen.getByRole("option", { name: "Acme — @acme" })).toBeVisible();
		expect(screen.queryByRole("option", { name: "Other — @other" })).not.toBeInTheDocument();
	});

	test("shows a billing toast with org settings navigation on org-owned 402", async () => {
		const error = Object.assign(new Error("This organization needs the Org plan"), { status: 402 });
		createAgentMock.mockRejectedValue(error);
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<CreateAgentDialog open onOpenChange={vi.fn()} scopes={scopes} userHandle="tony" />);

		await user.click(screen.getByRole("combobox", { name: "Scope" }));
		await user.click(await screen.findByRole("option", { name: "Acme — @acme" }));
		await user.type(screen.getByLabelText("Display Name"), "Ops Bot");
		await user.click(screen.getByRole("button", { name: /^Create Agent$/ }));

		await waitFor(() => {
			expect(toastErrorMock).toHaveBeenCalledWith(
				"This organization needs the Org plan before it can create agents.",
				expect.objectContaining({
					action: expect.objectContaining({ label: "Open billing" }),
				}),
			);
		});

		const action = toastErrorMock.mock.calls[0]?.[1]?.action;
		action.onClick();
		expect(navigateMock).toHaveBeenCalledWith({
			to: "/dashboard/organizations/$slug",
			params: { slug: "acme" },
			hash: "billing",
		});
	});
});
