import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ accept: vi.fn(), clear: vi.fn(), replace: vi.fn(), signOut: vi.fn() }));

vi.mock("@/lib/api-client", () => ({
	api: { legal: { accept: { $post: mocks.accept } } },
	parseApiResponse: (response: unknown) => response,
}));

vi.mock("@/lib/query-client", () => ({ queryClient: { clear: mocks.clear } }));

vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: mocks.signOut } }));

import { LegalAcceptance } from "./-legal-acceptance";

const status = {
	version: "2026-09-18",
	documentDigest: "document-digest",
	published: true,
	accepted: false,
	organizationName: null,
	canAccept: true,
};

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubGlobal("location", { replace: mocks.replace });
	mocks.accept.mockResolvedValue({ accepted: true });
});

test("requires an unchecked affirmative control and records the displayed version before continuing", async () => {
	render(<LegalAcceptance status={status} destination="/device/authorize?user_code=ABC" />);
	expect(screen.getByRole("button", { name: "Agree and continue" })).toBeDisabled();
	expect(screen.getByRole("checkbox")).not.toBeChecked();
	expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/legal/terms");
	await userEvent.click(screen.getByRole("checkbox"));
	await userEvent.click(screen.getByRole("button", { name: "Agree and continue" }));
	await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/device/authorize?user_code=ABC"));
	expect(mocks.accept).toHaveBeenCalledWith({
		json: {
			version: status.version,
			documentDigest: status.documentDigest,
			agreeToTerms: true,
			acknowledgePrivacy: true,
			organizationAuthority: false,
		},
	});
});

test("requires a separate declaration of authority for an organization", async () => {
	render(<LegalAcceptance status={{ ...status, organizationName: "Acme" }} destination="/dashboard" />);
	await userEvent.click(screen.getByRole("checkbox", { name: /I agree/ }));
	expect(screen.getByRole("button", { name: "Agree and continue" })).toBeDisabled();
	await userEvent.click(screen.getByRole("checkbox", { name: /authority to accept for Acme/ }));
	await userEvent.click(screen.getByRole("button", { name: "Agree and continue" }));
	await waitFor(() =>
		expect(mocks.accept).toHaveBeenCalledWith({ json: expect.objectContaining({ organizationAuthority: true }) }),
	);
});

test("does not continue when recording acceptance fails and keeps exit paths available", async () => {
	mocks.accept.mockRejectedValue(new Error("Reload the current documents"));
	render(<LegalAcceptance status={status} destination="/dashboard" />);
	await userEvent.click(screen.getByRole("checkbox"));
	await userEvent.click(screen.getByRole("button", { name: "Agree and continue" }));
	expect(await screen.findByRole("alert")).toHaveTextContent("Reload the current documents");
	expect(mocks.replace).not.toHaveBeenCalled();
	expect(screen.getByRole("link", { name: "Manage or cancel billing" })).toHaveAttribute("href", "/dashboard/billing");
	expect(screen.getByRole("link", { name: "Privacy or closure request" })).toHaveAttribute(
		"href",
		"mailto:support@yello.sh",
	);
});
