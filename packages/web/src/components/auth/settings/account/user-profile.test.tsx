import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	invalidateQueries: vi.fn(),
	toastSuccess: vi.fn(),
	updateUser: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}));

vi.mock("@/lib/queries", () => ({
	queryKeys: { profiles: { all: () => ["profiles"] } },
}));

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: mocks.toastSuccess },
}));

vi.mock("@better-auth-ui/react", () => ({
	useAuth: () => ({
		additionalFields: [],
		authClient: {},
		localization: {
			auth: { name: "Name" },
			settings: {
				profileUpdatedSuccess: "Profile updated",
				saveChanges: "Save changes",
				userProfile: "Profile",
			},
		},
	}),
	useSession: () => ({ data: { user: { name: "Alice" } } }),
	useUpdateUser: (_authClient: unknown, options: { onSuccess: () => void }) => ({
		isPending: false,
		mutate: (values: unknown) => {
			mocks.updateUser(values);
			options.onSuccess();
		},
	}),
}));

vi.mock("@/components/ui/button", () => ({
	Button: ({ children, ...props }: React.ComponentProps<"button">) => <button {...props}>{children}</button>,
}));

vi.mock("@/components/ui/card", () => ({
	Card: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	CardContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	CardFooter: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock("@/components/ui/field", () => ({
	Field: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	FieldError: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	FieldLabel: ({ children, htmlFor }: React.ComponentProps<"label">) => <label htmlFor={htmlFor}>{children}</label>,
}));

vi.mock("@/components/ui/input", () => ({
	Input: (props: React.ComponentProps<"input">) => <input {...props} />,
}));

vi.mock("@/components/ui/skeleton", () => ({
	Skeleton: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock("@/components/ui/spinner", () => ({ Spinner: () => <span>Loading</span> }));
vi.mock("./change-avatar", () => ({ ChangeAvatar: () => null }));
vi.mock("../../additional-field", () => ({ AdditionalField: () => null }));

const { UserProfile } = await import("./user-profile");

beforeEach(() => {
	vi.clearAllMocks();
	mocks.invalidateQueries.mockResolvedValue(undefined);
});

describe("UserProfile", () => {
	test("invalidates public profiles after saving", async () => {
		const user = userEvent.setup();
		render(<UserProfile />);

		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), "Alice Updated");
		await user.click(screen.getByRole("button", { name: "Save changes" }));

		expect(mocks.updateUser).toHaveBeenCalledWith({ name: "Alice Updated" });
		await waitFor(() =>
			expect(mocks.invalidateQueries).toHaveBeenCalledWith({
				queryKey: ["profiles"],
			}),
		);
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Profile updated");
	});
});
