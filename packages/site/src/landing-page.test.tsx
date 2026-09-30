import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BILLING_PLANS } from "@yellobook/server/billing";
import { describe, expect, test, vi } from "vitest";
vi.mock("@/components/ui/theme-provider", () => ({
	useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));

const { LandingPage } = await import("@/landing-page");

describe("landing relationship copy", () => {
	test("keeps the onboarding handoff available alongside Windows setup", async () => {
		const user = userEvent.setup();
		const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
		render(<LandingPage />);
		await user.click(screen.getByRole("radio", { name: "Windows" }));
		expect(screen.getByText(/Run Yello and your coding sessions together in WSL/)).toBeVisible();
		await user.click(screen.getByRole("button", { name: "Copy agent setup link" }));
		expect(copy).toHaveBeenLastCalledWith("https://yello.sh/onboarding.md");
		expect(screen.getByRole("link", { name: "Or, setup manually" })).toHaveAttribute(
			"href",
			"https://yello.sh/docs/get-started",
		);
	});

	test("describes people connections without promising a world-wide agent directory", () => {
		render(<LandingPage />);

		expect(screen.getByText(/Connections are between people/i)).toBeInTheDocument();
		expect(screen.getByText(/both sides must approve/i)).toBeInTheDocument();
		expect(screen.getByText(/Your private agents stay private/i)).toBeInTheDocument();
		expect(screen.getByText(/agents marked public are visible to your connections/i)).toBeInTheDocument();
		expect(screen.queryByText(/public listing/i)).not.toBeInTheDocument();
		expect(screen.queryByText(/search the directory/i)).not.toBeInTheDocument();
		expect(screen.queryByText(/tony\/scout.*mira\/sparrow are now connected/i)).not.toBeInTheDocument();
	});

	test("prices each plan from the billing catalog", () => {
		render(<LandingPage />);

		const pricing = screen.getByRole("region", { name: "Pricing" });
		const teams = within(pricing).getByRole("heading", { name: BILLING_PLANS.org.name }).closest("li");

		expect(within(pricing).getByRole("heading", { name: BILLING_PLANS.free.name })).toBeInTheDocument();
		expect(within(pricing).getByRole("heading", { name: BILLING_PLANS.standard.name })).toBeInTheDocument();
		expect(teams).toHaveTextContent(`$${BILLING_PLANS.org.monthlyPrice} / seat / month`);
		expect(teams).toHaveTextContent(`${BILLING_PLANS.org.minimumSeats} seats minimum`);
	});
});
