import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ConnectionRequestsDialog } from "./connection-requests-dialog";

vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "viewer" } } }) } }));

vi.mock("@/lib/queries", () => ({
	useConnectionRequests: () => ({
		data: [{ id: "resolved-request", status: "rejected" }],
		isPending: false,
		isError: false,
	}),
}));

vi.mock("./connection-request-card", () => ({
	ConnectionRequestCard: ({ request }: { request: { id: string } }) => <p>Request {request.id}</p>,
}));

it("shows past requests and scrolls to the request selected by a history link", () => {
	const scrollIntoView = vi.fn();
	Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
	render(
		<ConnectionRequestsDialog
			open
			tab="outgoing"
			selectedRequestId="resolved-request"
			onOpenChange={() => {}}
			onTabChange={() => {}}
		/>,
	);
	expect(screen.getByRole("switch", { name: "Show past requests" })).toHaveAttribute("aria-checked", "true");
	expect(within(screen.getByLabelText("Selected request")).getByText("Request resolved-request")).toBeInTheDocument();
	expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
});
