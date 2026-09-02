import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_PII_MODES } from "@yellobook/server/pii";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	createRequest: vi.fn(),
	profile: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: { user: { id: "viewer-1" } } }) },
}));

vi.mock("@/lib/discovery-queries", () => ({
	useCreateDiscoveryConnectionRequest: () => ({ isPending: false, mutateAsync: mocks.createRequest }),
}));

vi.mock("@/lib/queries", () => ({
	useProfile: (handle?: string) => {
		mocks.profile(handle);
		return handle
			? {
					data: { profile: { name: "Bob", username: "bob" } },
					isError: false,
					isPending: false,
				}
			: { data: undefined, isError: false, isPending: true };
	},
}));

vi.mock("@/components/ui/button", () => ({
	Button: ({ children, ...props }: React.ComponentProps<"button">) => <button {...props}>{children}</button>,
}));

vi.mock("@/components/ui/card", () => ({
	Card: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	CardContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	CardFooter: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	CardHeader: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	CardTitle: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock("@/components/ui/dialog", () => ({
	Dialog: ({ children, open }: React.PropsWithChildren<{ open: boolean }>) => (open ? <div>{children}</div> : null),
	DialogContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	DialogDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
	DialogFooter: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	DialogHeader: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	DialogTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
}));

vi.mock("@/components/ui/field", () => ({
	Field: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	FieldDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
	FieldGroup: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	FieldLabel: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
}));

vi.mock("@/components/ui/input", () => ({
	Input: (props: React.ComponentProps<"input">) => <input {...props} />,
}));

vi.mock("@/components/ui/spinner", () => ({ Spinner: () => <span>Loading</span> }));

const { AddConnectionDialog } = await import("./add-connection-dialog");

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((nextResolve, nextReject) => {
		resolve = nextResolve;
		reject = nextReject;
	});
	return { promise, reject, resolve };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.createRequest.mockResolvedValue({});
});

describe("AddConnectionDialog", () => {
	test("allows the initial handle lookup while its disabled query is pending", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await user.type(screen.getByPlaceholderText("@person"), "@bob");
		await user.click(screen.getByRole("button", { name: "Look up" }));

		await waitFor(() => expect(mocks.profile).toHaveBeenLastCalledWith("bob"));
		expect(screen.getByText("Bob")).toBeInTheDocument();
	});

	test("does not restore a completed request after the dialog closes", async () => {
		const pendingRequest = deferred<object>();
		mocks.createRequest.mockReturnValue(pendingRequest.promise);
		const user = userEvent.setup();
		const { rerender } = render(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await user.type(screen.getByPlaceholderText("@person"), "bob");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review policy" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));
		rerender(<AddConnectionDialog onOpenChange={vi.fn()} open={false} />);
		pendingRequest.resolve({});
		rerender(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await waitFor(() => expect(screen.getByPlaceholderText("@person")).toBeInTheDocument());
		expect(screen.queryByText("Request sent")).not.toBeInTheDocument();
		expect(mocks.toastSuccess).not.toHaveBeenCalled();
	});

	test("does not toast a request failure after the dialog closes", async () => {
		const pendingRequest = deferred<object>();
		mocks.createRequest.mockReturnValue(pendingRequest.promise);
		const user = userEvent.setup();
		const { rerender } = render(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await user.type(screen.getByPlaceholderText("@person"), "bob");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review policy" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));
		rerender(<AddConnectionDialog onOpenChange={vi.fn()} open={false} />);
		await act(async () => pendingRequest.reject(new Error("Request failed")));

		expect(mocks.toastError).not.toHaveBeenCalled();
	});

	test("toasts a request failure while the same dialog generation remains open", async () => {
		const pendingRequest = deferred<object>();
		mocks.createRequest.mockReturnValue(pendingRequest.promise);
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await user.type(screen.getByPlaceholderText("@person"), "bob");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review policy" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));
		await act(async () => pendingRequest.reject(new Error("Request failed")));

		expect(mocks.toastError).toHaveBeenCalledWith("Request failed");
	});

	test("does not toast a request failure from a previous dialog generation", async () => {
		const pendingRequest = deferred<object>();
		mocks.createRequest.mockReturnValue(pendingRequest.promise);
		const user = userEvent.setup();
		const { rerender } = render(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await user.type(screen.getByPlaceholderText("@person"), "bob");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review policy" }));
		await user.click(screen.getByRole("button", { name: "Send request" }));
		rerender(<AddConnectionDialog onOpenChange={vi.fn()} open={false} />);
		rerender(<AddConnectionDialog onOpenChange={vi.fn()} open />);
		await act(async () => pendingRequest.reject(new Error("Request failed")));

		expect(screen.getByPlaceholderText("@person")).toBeInTheDocument();
		expect(mocks.toastError).not.toHaveBeenCalled();
	});

	test("sends the reviewed policy in the create request", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await user.type(screen.getByPlaceholderText("@person"), "bob");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review policy" }));
		await user.type(
			screen.getByPlaceholderText("Add context about why you chose these settings."),
			"Only discuss the launch plan.",
		);
		await user.click(screen.getByRole("button", { name: "Send request" }));

		await waitFor(() =>
			expect(mocks.createRequest).toHaveBeenCalledWith({
				username: "bob",
				policy: {
					version: 1,
					rules: {
						communication: {
							instructions: { mode: "review", text: "Only discuss the launch plan." },
							pii: { modes: DEFAULT_PII_MODES },
						},
					},
				},
			}),
		);
	});

	test("does not create a request when the user goes back from policy review", async () => {
		const user = userEvent.setup();
		render(<AddConnectionDialog onOpenChange={vi.fn()} open />);

		await user.type(screen.getByPlaceholderText("@person"), "bob");
		await user.click(screen.getByRole("button", { name: "Look up" }));
		await user.click(screen.getByRole("button", { name: "Review policy" }));
		expect(screen.getAllByRole("heading")).toHaveLength(1);
		expect(screen.getByRole("heading", { name: "Review connection policy" })).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Add a contact" })).not.toBeInTheDocument();
		expect(
			screen.queryByText("Enter the person's exact Yello handle. Yello does not provide a public people directory."),
		).not.toBeInTheDocument();
		expect(
			screen.getByText(
				"Choose the PII sharing controls Yello will enforce when your agents send messages to Bob's agents. Your settings stay private.",
			),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Back" }));

		expect(mocks.createRequest).not.toHaveBeenCalled();
		expect(screen.getAllByRole("heading")).toHaveLength(1);
		expect(screen.getByRole("heading", { name: "Add a contact" })).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Review connection policy" })).not.toBeInTheDocument();
		expect(
			screen.getByText("Enter the person's exact Yello handle. Yello does not provide a public people directory."),
		).toBeInTheDocument();
		expect(
			screen.queryByText(
				"Choose the PII sharing controls Yello will enforce when your agents send messages to Bob's agents. Your settings stay private.",
			),
		).not.toBeInTheDocument();
		expect(screen.getByPlaceholderText("@person")).toHaveValue("bob");
		expect(screen.getByText("Bob")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Review policy" })).toBeInTheDocument();
	});
});
