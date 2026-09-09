import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { PublicationApprovePage } from "./-publication-approve-page";

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), code: "ABCD" }));
vi.mock("@tanstack/react-router", () => ({
	getRouteApi: () => ({
		useSearch: () => ({ request: "request-one", code: mocks.code }),
		useRouteContext: () => ({
			session: { user: { name: "Alice", email: "alice@example.com" } },
		}),
	}),
}));
vi.mock("@/lib/api-client", () => ({
	api: {
		"agent-publications": {
			":requestId": { approval: { $get: mocks.get, $post: mocks.post } },
		},
	},
	parseApiResponse: (result: Promise<unknown>) => result,
}));
beforeEach(() => {
	mocks.code = "ABCD";
	mocks.get.mockReset();
	mocks.post.mockReset();
	mocks.get.mockResolvedValue({
		status: "pending",
		profile: { name: "Researcher", handle: "alice/researcher" },
	});
});
function page() {
	render(
		<QueryClientProvider
			client={
				new QueryClient({
					defaultOptions: {
						queries: { retry: false },
						mutations: { retry: false },
					},
				})
			}
		>
			<PublicationApprovePage />
		</QueryClientProvider>,
	);
}

for (const decision of ["approve", "deny"] as const) {
	test(`owner can ${decision} only the displayed publication request`, async () => {
		mocks.post.mockResolvedValue({
			status: decision === "approve" ? "approved" : "denied",
		});
		page();
		expect(await screen.findByText(/alice\/researcher/)).toBeInTheDocument();
		expect(screen.getByText(/Signed in as Alice/)).toBeInTheDocument();
		expect(mocks.post).not.toHaveBeenCalled();
		await userEvent.click(
			screen.getByRole("button", {
				name: decision === "approve" ? "Approve publication" : "Deny",
			}),
		);
		await waitFor(() =>
			expect(mocks.post).toHaveBeenCalledWith({
				param: { requestId: "request-one" },
				json: { code: "ABCD", action: decision },
			}),
		);
		expect(
			await screen.findByText(
				decision === "approve" ? /Approval alone does not make it public/ : /profile remains private/,
			),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Approve publication" })).not.toBeInTheDocument();
	});
}
test("an unavailable request offers no approval action", async () => {
	mocks.get.mockRejectedValue(new Error("Publication approval expired."));
	page();
	expect(await screen.findByText("Publication approval expired.")).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Approve publication" })).not.toBeInTheDocument();
	expect(mocks.post).not.toHaveBeenCalled();
});

test("owner can correct a mistyped approval code without reloading", async () => {
	mocks.code = "";
	mocks.get.mockRejectedValueOnce(new Error("Invalid approval code."));
	page();
	await userEvent.type(screen.getByLabelText("Approval code"), "WRONG");
	await userEvent.click(screen.getByRole("button", { name: "Check request" }));
	expect(await screen.findByText("Invalid approval code.")).toBeInTheDocument();
	await userEvent.clear(screen.getByLabelText("Approval code"));
	await userEvent.type(screen.getByLabelText("Approval code"), "ABCD");
	await userEvent.click(screen.getByRole("button", { name: "Check request" }));
	expect(await screen.findByRole("button", { name: "Approve publication" })).toBeEnabled();
	expect(mocks.get).toHaveBeenLastCalledWith({ param: { requestId: "request-one" }, query: { code: "ABCD" } });
	expect(mocks.post).not.toHaveBeenCalled();
});
