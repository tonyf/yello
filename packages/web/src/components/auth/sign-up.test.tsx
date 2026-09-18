import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BetterFetchError } from "better-auth/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

type SignUpValues = { name: string; email: string; password: string; username?: string };

type MutationCallbacks = {
	onSuccess: (data: unknown, values: SignUpValues) => void;
	onError: (error: BetterFetchError) => void;
};

const mocks = vi.hoisted(() => ({
	signUp: vi.fn(),
	navigate: vi.fn(),
	validateUsername: vi.fn(),
	resetFetchOptions: vi.fn(),
	toastError: vi.fn(),
	callbacks: undefined as MutationCallbacks | undefined,
	requireEmailVerification: true,
	pending: false,
	legalVersion: { version: "2026-09-18", documentDigest: "current-digest", published: true } as
		| { version: string; documentDigest: string; published: boolean }
		| undefined,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useIsMutating: () => 0,
	useQuery: () => ({ data: mocks.legalVersion, isError: false }),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@better-auth-ui/react", () => ({
	AuthPrompts: () => null,
	useAuth: () => ({
		authClient: {},
		basePaths: { auth: "/auth" },
		viewPaths: { auth: { signIn: "sign-in", verifyEmail: "verify-email" } },
		redirectTo: "/dashboard/agents",
		navigate: mocks.navigate,
		Link: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
		plugins: [],
		socialProviders: [],
		emailAndPassword: {
			enabled: true,
			confirmPassword: true,
			name: false,
			minPasswordLength: 8,
			maxPasswordLength: 128,
			requireEmailVerification: mocks.requireEmailVerification,
		},
		additionalFields: [
			{
				name: "username",
				type: "string",
				label: "Username",
				required: true,
				signUp: false,
				validate: mocks.validateUsername,
			},
		],
		localization: {
			auth: {
				name: "Name",
				namePlaceholder: "Name",
				email: "Email",
				emailPlaceholder: "Email",
				password: "Password",
				passwordPlaceholder: "Password",
				confirmPassword: "Confirm password",
				confirmPasswordPlaceholder: "Confirm password",
				fieldRequired: "This field is required.",
				invalidEmail: "Enter a valid email.",
				passwordsDoNotMatch: "Passwords do not match.",
				tooShort: "Use at least {{min}} characters.",
				tooLong: "Use at most {{max}} characters.",
				passwordCompromised: "Choose a password that has not appeared in a breach.",
				showPassword: "Show password",
				hidePassword: "Hide password",
				signIn: "Sign in",
				signUp: "Sign Up",
				alreadyHaveAnAccount: "Already have an account?",
			},
		},
	}),
	useFetchOptions: () => ({ fetchOptions: {}, resetFetchOptions: mocks.resetFetchOptions }),
	useSignUpEmail: (_client: unknown, callbacks: MutationCallbacks) => {
		mocks.callbacks = callbacks;

		return { mutateAsync: mocks.signUp, isPending: mocks.pending };
	},
}));

import { SignUp } from "./sign-up";

beforeEach(() => {
	vi.clearAllMocks();
	sessionStorage.clear();
	mocks.requireEmailVerification = true;
	mocks.pending = false;
	mocks.legalVersion = { version: "2026-09-18", documentDigest: "current-digest", published: true };
	mocks.validateUsername.mockResolvedValue(undefined);
});

async function credentials(user: ReturnType<typeof userEvent.setup>, confirmation = "Private-test-password-47") {
	await user.type(screen.getByLabelText("Email", { exact: true }), "alice@example.com");
	await user.type(screen.getByLabelText("Password", { exact: true }), "Private-test-password-47");
	await user.type(screen.getByLabelText("Confirm password", { exact: true }), confirmation);
}

function serverError(code: string, message = code): BetterFetchError {
	return { error: { code, message }, message } as BetterFetchError;
}

describe("credential-only sign-up", () => {
	test("submits credentials immediately and defers profile fields", async () => {
		const user = userEvent.setup();
		const onSuccess = vi.fn();
		render(<SignUp onSignUpSuccess={onSuccess} />);
		expect(screen.queryByLabelText("Name", { exact: true })).not.toBeInTheDocument();
		expect(screen.queryByLabelText("Username", { exact: true })).not.toBeInTheDocument();
		expect(screen.queryByText(/Step \d of/)).not.toBeInTheDocument();
		await credentials(user);
		await user.click(screen.getByRole("button", { name: /Sign Up/ }));
		await waitFor(() => expect(mocks.signUp).toHaveBeenCalledOnce());
		expect(mocks.signUp).toHaveBeenCalledWith({
			name: "",
			callbackURL: "/dashboard/agents",
			email: "alice@example.com",
			password: "Private-test-password-47",
			legalAcceptance: { version: "2026-09-18", documentDigest: "current-digest" },
			fetchOptions: {},
		});
		expect(mocks.validateUsername).not.toHaveBeenCalled();
		expect(mocks.navigate).not.toHaveBeenCalled();
		act(() => mocks.callbacks?.onSuccess({}, mocks.signUp.mock.calls[0][0]));
		expect(sessionStorage.getItem("better-auth-ui.verify-email")).toBe("alice@example.com");
		expect(mocks.navigate).toHaveBeenCalledWith({ to: "/auth/verify-email?redirectTo=%2Fdashboard%2Fagents" });
		expect(onSuccess).not.toHaveBeenCalled();
	});
	test("ties signup to conspicuous terms links without an extra checkbox", () => {
		render(<SignUp />);
		expect(screen.getByText(/By signing up, you agree to our/)).toBeVisible();
		expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/legal/terms");
		expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/legal/privacy");
		expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
	});
	test("does not record assent to unpublished drafts", async () => {
		mocks.legalVersion = { version: "2026-09-18", documentDigest: "current-digest", published: false };
		const user = userEvent.setup();
		render(<SignUp />);
		expect(screen.queryByText(/By signing up, you agree/)).not.toBeInTheDocument();
		await credentials(user);
		await user.click(screen.getByRole("button", { name: /Sign Up/ }));
		await waitFor(() => expect(mocks.signUp).toHaveBeenCalledOnce());
		expect(mocks.signUp.mock.calls[0][0].legalAcceptance).toBeUndefined();
	});
	test("waits for the current documents before allowing signup", () => {
		mocks.legalVersion = undefined;
		render(<SignUp />);
		expect(screen.getByRole("button", { name: /Sign Up/ })).toBeDisabled();
	});
	test("shows mismatch inline and retains credentials for correction", async () => {
		const user = userEvent.setup();
		render(<SignUp />);
		await credentials(user, "Different-password-47");
		await user.click(screen.getByRole("button", { name: /Sign Up/ }));
		expect(screen.getByText("Passwords do not match.")).toBeVisible();
		await waitFor(() => expect(screen.getByLabelText("Confirm password", { exact: true })).toHaveFocus());
		expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("Private-test-password-47");
		expect(mocks.signUp).not.toHaveBeenCalled();
	});
	test("shows compromised-password errors at the field and allows retry", async () => {
		const user = userEvent.setup();
		render(<SignUp />);
		await credentials(user);
		await user.click(screen.getByRole("button", { name: /Sign Up/ }));
		act(() => mocks.callbacks?.onError(serverError("PASSWORD_COMPROMISED")));
		expect(screen.getByText("Choose a password that has not appeared in a breach.")).toBeVisible();
		expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
		expect(screen.getByLabelText("Email", { exact: true })).toHaveValue("alice@example.com");
		expect(mocks.resetFetchOptions).toHaveBeenCalledOnce();
	});
	test("disables the form during account creation", () => {
		mocks.pending = true;
		render(<SignUp />);
		expect(screen.getByRole("button", { name: /Sign Up/ })).toBeDisabled();
		expect(screen.getByLabelText("Email", { exact: true })).toBeDisabled();
	});
});
