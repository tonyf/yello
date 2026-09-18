import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Values = { email: string; password: string; fetchOptions: object };

type Callbacks = {
	onError: (error: { error: { code: string } }, values: Values) => void;
	onSuccess: (data: unknown) => void;
};

const mocks = vi.hoisted(() => ({
	signIn: vi.fn(),
	navigate: vi.fn(),
	continuation: vi.fn(),
	resetFetchOptions: vi.fn(),
	pending: false,
	callbacks: undefined as Callbacks | undefined,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useIsMutating: () => Number(mocks.pending),
}));

vi.mock("@/lib/auth/use-sign-in-continuation", async (original) => ({
	...(await original<typeof import("@/lib/auth/use-sign-in-continuation")>()),
	useSignInContinuation: () => mocks.continuation,
}));

vi.mock("@better-auth-ui/react", () => ({
	AuthPrompts: () => null,
	useLastLoginMethod: () => ({ method: null, localization: {} }),
	useAuth: () => ({
		authClient: {},
		plugins: [],
		socialProviders: [],
		basePaths: { auth: "/auth" },
		viewPaths: { auth: { signUp: "sign-up", verifyEmail: "verify-email" } },
		navigate: mocks.navigate,
		Link: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
		emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 128 },
		localization: {
			auth: {
				signIn: "Sign in",
				email: "Email",
				password: "Password",
				signUp: "Sign up",
				showPassword: "Show password",
				hidePassword: "Hide password",
				fieldRequired: "Required",
				tooShort: "Use at least {{min}} characters.",
				tooLong: "Use at most {{max}} characters.",
				invalidEmail: "Enter a valid email.",
			},
		},
	}),
	useFetchOptions: () => ({ fetchOptions: {}, resetFetchOptions: mocks.resetFetchOptions }),
	useSignInEmail: (_client: unknown, callbacks: Callbacks) => {
		mocks.callbacks = callbacks;

		return { mutateAsync: mocks.signIn, isPending: mocks.pending };
	},
}));

import { SignIn } from "./sign-in";

describe("SignIn", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.pending = false;
		sessionStorage.clear();
	});

	async function fillCredentials(user: ReturnType<typeof userEvent.setup>) {
		await user.type(screen.getByLabelText("Email"), "alice@example.com");
		await user.type(screen.getByLabelText("Password", { exact: true }), "Private-password-47");
	}

	test("prevents duplicate submission while pending and permits a corrected password after failure", async () => {
		const user = userEvent.setup();
		const { rerender } = render(<SignIn />);
		await fillCredentials(user);
		await user.click(screen.getByRole("button", { name: "Show password" }));
		expect(screen.getByLabelText("Password", { exact: true })).toHaveAttribute("type", "text");
		expect(mocks.signIn).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: /Sign in/ }));
		expect(mocks.signIn).toHaveBeenCalledWith({
			email: "alice@example.com",
			password: "Private-password-47",
			fetchOptions: {},
		});
		mocks.pending = true;
		rerender(<SignIn />);
		expect(screen.getByLabelText("Email")).toBeDisabled();
		expect(screen.getByLabelText("Password", { exact: true })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: /Sign in/ }));
		expect(mocks.signIn).toHaveBeenCalledOnce();
		act(() =>
			mocks.callbacks?.onError({ error: { code: "INVALID_EMAIL_OR_PASSWORD" } }, mocks.signIn.mock.calls[0][0]),
		);
		mocks.pending = false;
		rerender(<SignIn />);
		expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
		expect(screen.getByLabelText("Email")).toHaveValue("alice@example.com");
		expect(mocks.resetFetchOptions).toHaveBeenCalledOnce();
		await user.type(screen.getByLabelText("Password", { exact: true }), "Corrected-password-47");
		await user.click(screen.getByRole("button", { name: /Sign in/ }));
		expect(mocks.signIn).toHaveBeenLastCalledWith({
			email: "alice@example.com",
			password: "Corrected-password-47",
			fetchOptions: {},
		});
		const session = { user: { id: "alice" } };
		act(() => mocks.callbacks?.onSuccess(session));
		expect(mocks.continuation).toHaveBeenCalledWith(session);
	});

	test("routes unverified accounts to email verification without continuing sign-in", async () => {
		const user = userEvent.setup();
		render(<SignIn />);
		await fillCredentials(user);
		await user.click(screen.getByRole("button", { name: /Sign in/ }));
		act(() => mocks.callbacks?.onError({ error: { code: "EMAIL_NOT_VERIFIED" } }, mocks.signIn.mock.calls[0][0]));
		expect(sessionStorage.getItem("better-auth-ui.verify-email")).toBe("alice@example.com");
		expect(mocks.navigate).toHaveBeenCalledWith({ to: "/auth/verify-email" });
		expect(mocks.continuation).not.toHaveBeenCalled();
		expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
	});
});
