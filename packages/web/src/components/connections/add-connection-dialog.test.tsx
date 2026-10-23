import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_PII_MODES } from "@yellobook/privacy/policy";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	profile: vi.fn(),
	request: vi.fn().mockResolvedValue({}),
	error: vi.fn(),
	success: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.error, success: mocks.success } }));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: null }) },
}));

vi.mock("@/lib/discovery-queries", () => ({
	useConnectionRequestTarget: ({ username }: { username?: string }) => {
		mocks.profile({ username });

		return {
			data:
				username === "alice" || username === "blankbio"
					? {
							profile: {
								userId: `${username}-id`,
								name: username === "alice" ? "Alice Example" : "Blank Bio",
								username,
								image: null,
								bio:
									username === "alice"
										? "  Builds dependable tools.\nWith extraordinarilylongidentifiers.  "
										: " \n\t ",
							},
						}
					: undefined,
			isError: false,
			isFetching: false,
		};
	},
	useCreateDiscoveryConnectionRequest: () => ({
		isPending: false,
		mutateAsync: mocks.request,
	}),
}));

const { AddConnectionDialog } = await import("./add-connection-dialog");

beforeEach(() => {
	vi.clearAllMocks();
});

describe("AddConnectionDialog", () => {
	test("looks up an invite handle without sending a request before review", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={() => undefined} open initialHandle="alice" />);
		expect(screen.getByLabelText(/Yello handle/)).toHaveValue("alice");
		expect(screen.getByRole("region", { name: "Profile for Alice Example" })).toBeInTheDocument();
		expect(mocks.request).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Review rules" }));
		expect(screen.getByRole("dialog", { name: "Review connection rules" })).toBeInTheDocument();
		expect(mocks.request).not.toHaveBeenCalled();
	});

	test("sends a request under the default rules without reviewing them", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<AddConnectionDialog onOpenChange={onOpenChange} open initialHandle="alice" />);

		await user.click(screen.getByRole("button", { name: "Send request" }));

		expect(mocks.request).toHaveBeenCalledWith({ username: "alice" });
		await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
		expect(mocks.success).toHaveBeenCalledWith("Connection request sent");
	});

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
		expect(input).toHaveAttribute("placeholder", "e.g. jordan");

		await user.type(input, "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));

		expect(mocks.profile).toHaveBeenLastCalledWith({ username: "alice" });
	});

	test("shows a trimmed public bio in the profile identity hierarchy", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={() => undefined} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));

		const profile = await screen.findByRole("region", { name: "Profile for Alice Example" });
		const bio = within(profile).getByText("@alice").nextElementSibling;
		expect(bio).toHaveTextContent("Builds dependable tools. With extraordinarilylongidentifiers.");
		expect(bio).toHaveClass("whitespace-pre-wrap", "break-words");
	});

	test("does not render a blank public bio", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={() => undefined} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "blankbio");
		await user.click(screen.getByRole("button", { name: "Look up" }));

		expect(await screen.findByRole("region", { name: "Profile for Blank Bio" })).toBeInTheDocument();
		expect(screen.getByText("@blankbio").nextElementSibling).toBeNull();
	});

	test("sends the reviewed policy and closes after sending a connection request", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<AddConnectionDialog onOpenChange={onOpenChange} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review rules" }));
		await user.type(
			screen.getByPlaceholderText("Add context about why you chose these settings."),
			"Only discuss the launch plan.",
		);
		await user.click(screen.getByRole("button", { name: "Send request" }));

		expect(mocks.request).toHaveBeenCalledWith({
			username: "alice",
			policy: {
				version: 1,
				rules: {
					communication: {
						instructions: { mode: "review", text: "Only discuss the launch plan." },
						pii: { modes: DEFAULT_PII_MODES },
					},
				},
			},
		});
		await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
	});

	test("returns to the selected profile without sending when the user goes back", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={() => undefined} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review rules" }));

		const policyDialog = screen.getByRole("dialog");
		const policyTitleId = policyDialog.getAttribute("aria-labelledby");
		expect(policyTitleId).toBeTruthy();
		expect(document.querySelectorAll(`[id="${policyTitleId}"]`)).toHaveLength(1);
		expect(screen.getByRole("heading", { name: "Review connection rules" })).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Add a contact" })).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Back" }));

		expect(mocks.request).not.toHaveBeenCalled();
		const lookupDialog = screen.getByRole("dialog");
		const lookupTitleId = lookupDialog.getAttribute("aria-labelledby");
		expect(lookupTitleId).toBeTruthy();
		expect(document.querySelectorAll(`[id="${lookupTitleId}"]`)).toHaveLength(1);
		expect(screen.getByRole("heading", { name: "Add a contact" })).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Review connection rules" })).not.toBeInTheDocument();
		expect(screen.getByLabelText(/Yello handle/)).toHaveValue("alice");
		expect(screen.getByRole("button", { name: "Review rules" })).toBeInTheDocument();
	});

	test("ignores send completion from a previous dialog instance", async () => {
		let resolveRequest: (() => void) | undefined;
		mocks.request.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveRequest = resolve;
				}),
		);
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		const { rerender } = render(<AddConnectionDialog onOpenChange={onOpenChange} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review rules" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));

		rerender(<AddConnectionDialog onOpenChange={onOpenChange} open={false} />);
		rerender(<AddConnectionDialog onOpenChange={onOpenChange} open />);
		await act(async () => resolveRequest?.());

		expect(onOpenChange).not.toHaveBeenCalledWith(false);
		expect(mocks.success).not.toHaveBeenCalled();
	});

	test("ignores send failure from a previous dialog instance", async () => {
		let rejectRequest: ((error: Error) => void) | undefined;
		mocks.request.mockImplementationOnce(
			() =>
				new Promise<void>((_resolve, reject) => {
					rejectRequest = reject;
				}),
		);
		const user = userEvent.setup();
		const { rerender } = render(<AddConnectionDialog onOpenChange={() => undefined} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review rules" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));

		rerender(<AddConnectionDialog onOpenChange={() => undefined} open={false} />);
		rerender(<AddConnectionDialog onOpenChange={() => undefined} open />);
		await act(async () => rejectRequest?.(new Error("Request failed")));

		expect(mocks.error).not.toHaveBeenCalled();
	});

	test("shows a request failure while the current dialog remains open", async () => {
		mocks.request.mockRejectedValueOnce(new Error("Request failed"));
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={() => undefined} open />);

		await user.type(screen.getByLabelText(/Yello handle/), "alice");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review rules" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));

		await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("Request failed"));
	});
});
