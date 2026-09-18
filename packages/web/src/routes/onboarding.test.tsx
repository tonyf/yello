import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ updateUser: vi.fn(), invalidate: vi.fn(), replace: vi.fn() }));

vi.mock("@/lib/auth-client", () => ({
	authClient: { updateUser: mocks.updateUser },
	invalidateSessionQuery: mocks.invalidate,
}));

vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/components/wordmark", () => ({ Wordmark: () => <span>Yello</span> }));

import { ProfileOnboarding } from "./-onboarding-page";

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("location", { origin: "https://yello.test", replace: mocks.replace });
	mocks.updateUser.mockResolvedValue({ data: { status: true } });
});

async function fillProfile() {
	const user = userEvent.setup();
	await user.type(screen.getByLabelText("Name"), " Alice Example ");
	await user.clear(screen.getByLabelText("Username"));
	await user.type(screen.getByLabelText("Username"), "Alice-Example");

	return user;
}

test("saves both profile fields before continuing to the original destination", async () => {
	render(<ProfileOnboarding user={{ name: "" }} destination="/device/authorize?user_code=ABC" />);
	const user = await fillProfile();
	await user.click(screen.getByRole("button", { name: /Continue/ }));
	await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/device/authorize?user_code=ABC"));
	expect(mocks.updateUser).toHaveBeenCalledWith({ name: "Alice Example", username: "alice-example" });
	expect(mocks.invalidate).toHaveBeenCalledOnce();
});

test("keeps profile values on username conflicts and allows correction", async () => {
	mocks.updateUser.mockResolvedValueOnce({ error: { message: "Username is already taken" } });
	render(<ProfileOnboarding user={{ name: "" }} destination="/dashboard/agents" />);
	const user = await fillProfile();
	await user.click(screen.getByRole("button", { name: /Continue/ }));
	expect(await screen.findByRole("alert")).toHaveTextContent("Username is already taken");
	expect(screen.getByLabelText("Name")).toHaveValue(" Alice Example ");
	expect(mocks.replace).not.toHaveBeenCalled();
	await user.clear(screen.getByLabelText("Username"));
	await user.type(screen.getByLabelText("Username"), "alice-new");
	await user.click(screen.getByRole("button", { name: /Continue/ }));
	await waitFor(() =>
		expect(mocks.replace).toHaveBeenCalledWith("/onboarding?redirectTo=%2Fdashboard%2Fagents&step=cli"),
	);
	expect(mocks.updateUser).toHaveBeenLastCalledWith({ name: "Alice Example", username: "alice-new" });
});

test("rejects whitespace names and invalid handles before saving", async () => {
	render(<ProfileOnboarding user={{ name: "   ", username: "valid-name" }} destination="/dashboard/agents" />);
	const user = userEvent.setup();
	await user.click(screen.getByRole("button", { name: /Continue/ }));
	expect(screen.getByRole("alert")).toHaveTextContent("Enter your name");
	await user.type(screen.getByLabelText("Name"), "Alice");
	await user.clear(screen.getByLabelText("Username"));
	await user.type(screen.getByLabelText("Username"), "-invalid");
	await user.click(screen.getByRole("button", { name: /Continue/ }));
	expect(screen.getByRole("alert")).toHaveTextContent("Start and end");
	expect(mocks.updateUser).not.toHaveBeenCalled();
});

test("prevents duplicate saves and recovers from a network failure", async () => {
	let rejectRequest: ((error: Error) => void) | undefined;
	mocks.updateUser.mockImplementationOnce(
		() =>
			new Promise((_resolve, reject) => {
				rejectRequest = reject;
			}),
	);
	render(<ProfileOnboarding user={{ name: "Alice", username: "alice" }} destination="/dashboard/agents" />);
	const user = userEvent.setup();
	await user.dblClick(screen.getByRole("button", { name: /Continue/ }));
	expect(mocks.updateUser).toHaveBeenCalledOnce();
	expect(screen.getByRole("button", { name: /Continue/ })).toBeDisabled();
	await act(async () => rejectRequest?.(new Error("Offline")));
	expect(screen.getByRole("alert")).toHaveTextContent("Please try again");
	expect(screen.getByRole("button", { name: /Continue/ })).toBeEnabled();
});

test.each([
	["Li", "li01"],
	["A B", "ab01"],
	["A", "a01"],
])("submits a valid generated handle for the short name %s", async (name, username) => {
	render(<ProfileOnboarding user={{ name }} destination="/dashboard" />);
	const user = userEvent.setup();
	expect(screen.getByLabelText("Username")).toHaveValue(username);
	await user.click(screen.getByRole("button", { name: /Continue/ }));
	await waitFor(() => expect(mocks.updateUser).toHaveBeenCalledWith({ name, username }));
});

test("prefills a suggestion, supports refresh, and leaves the name alone", async () => {
	render(<ProfileOnboarding user={{ name: "Alice" }} destination="/dashboard" />);
	const user = userEvent.setup();
	const field = screen.getByLabelText("Username") as HTMLInputElement;
	const first = field.value;
	expect(first).toBe("alice");
	expect(screen.getByPlaceholderText("Your name")).toHaveValue("Alice");
	await user.click(screen.getByRole("button", { name: "Generate another username" }));
	expect(field.value).toMatch(/^alice\d{2}$/);
	await user.click(screen.getByRole("button", { name: "Generate another username" }));
	expect(field.value).toMatch(/^alice\d{2}$/);
	expect(screen.getByLabelText("Name")).toHaveValue("Alice");
	expect(mocks.updateUser).not.toHaveBeenCalled();
	await user.clear(field);
	expect(screen.getByPlaceholderText("Choose a username")).toHaveValue("");
	await user.type(field, "my-own-handle");
	expect(field).toHaveValue("my-own-handle");
});

test("preserves an existing username instead of generating over it", () => {
	render(<ProfileOnboarding user={{ name: "", username: "existing-handle" }} destination="/dashboard" />);
	expect(screen.getByLabelText("Username")).toHaveValue("existing-handle");
});

test("focuses the name and builds the username as each character is typed", async () => {
	render(<ProfileOnboarding user={{ name: "" }} destination="/dashboard" />);
	const user = userEvent.setup();
	const name = screen.getByLabelText("Name");
	const username = screen.getByLabelText("Username");
	expect(name).toHaveFocus();
	expect(username).toHaveValue("");

	for (const [character, expected] of [
		["T", "t01"],
		["o", "to01"],
		["n", "ton"],
		["y", "tony"],
		[" ", "tony"],
		["F", "tonyf"],
		["rancis", "tonyf"],
	]) {
		await user.keyboard(character);
		expect(username).toHaveValue(expected);
	}

	await user.clear(name);
	expect(username).toHaveValue("");
	await user.type(name, "José O’Neill");
	expect(username).toHaveValue("joseo");
});

test("refresh replaces a short name's suffix and continues following name edits", async () => {
	render(<ProfileOnboarding user={{ name: "Li" }} destination="/dashboard" />);
	const user = userEvent.setup();
	const field = screen.getByLabelText("Username") as HTMLInputElement;
	await user.click(screen.getByRole("button", { name: "Generate another username" }));
	expect(field.value).toMatch(/^li\d{2}$/);
	expect(field.value).not.toBe("li01");
	const refreshed = field.value;
	await user.click(screen.getByRole("button", { name: "Generate another username" }));
	expect(field.value).toMatch(/^li\d{2}$/);
	expect(field.value).not.toBe(refreshed);
	const suffix = field.value.slice(-2);
	await user.type(screen.getByLabelText("Name"), " Wei");
	expect(field.value).toBe(`liw${suffix}`);
});

test("preserves custom usernames when the name changes", async () => {
	render(<ProfileOnboarding user={{ name: "Tony Francis" }} destination="/dashboard" />);
	const user = userEvent.setup();
	await user.clear(screen.getByLabelText("Username"));
	await user.type(screen.getByLabelText("Username"), "custom-handle");
	await user.type(screen.getByLabelText("Name"), " Jr");
	expect(screen.getByLabelText("Username")).toHaveValue("custom-handle");
});
