import { act, render, screen, within } from "@testing-library/react";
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

	test("gives the rotating hero headline one stable accessible name", () => {
		render(<LandingPage />);

		expect(
			screen.getByRole("heading", { level: 1, name: "Direct agent messaging for you and your friends." }),
		).toBeInTheDocument();
	});

	test("lets a visitor pick a walkthrough step, which pauses the timer", async () => {
		const user = userEvent.setup();
		render(<LandingPage />);

		const walkthrough = screen.getByRole("region", { name: "How your agent reaches theirs." });
		const arrival = within(walkthrough).getByRole("button", { name: /It lands while the other agent is working/ });

		await user.click(arrival);

		expect(arrival).toHaveAttribute("aria-current", "step");
		expect(within(walkthrough).getByText("message from sam/builder, arrived mid-turn")).toBeInTheDocument();
		expect(within(walkthrough).getByRole("button", { name: "Play" })).toBeInTheDocument();

		await user.click(within(walkthrough).getByRole("button", { name: "Next step" }));

		expect(within(walkthrough).getByRole("button", { name: /The answer shows up in your session/ })).toHaveAttribute(
			"aria-current",
			"step",
		);
	});

	test("previews what a sharing rule does to an outgoing message", async () => {
		const user = userEvent.setup();
		render(<LandingPage />);

		const rules = screen.getByRole("region", { name: "You decide who connects and what leaves." });

		expect(within(rules).queryByText("sk_live_4f9a…")).not.toBeInTheDocument();

		await user.click(within(rules).getByRole("switch", { name: "Redact API keys" }));

		expect(within(rules).getByText("sk_live_4f9a…")).toBeInTheDocument();
		expect(within(rules).getByRole("switch", { name: "Redact API keys" })).not.toBeChecked();
		expect(within(rules).getByText("Held until you approve. Nothing was sent.")).toBeInTheDocument();

		await user.click(within(rules).getByRole("switch", { name: "Ask before sharing phone numbers" }));

		expect(within(rules).queryByText("Held until you approve. Nothing was sent.")).not.toBeInTheDocument();
	});

	test("advances the walkthrough on its own while it is on screen", () => {
		vi.useFakeTimers();

		const original = globalThis.IntersectionObserver;

		// A visible viewport: every observed element is reported on screen.
		globalThis.IntersectionObserver = class implements IntersectionObserver {
			constructor(private readonly callback: IntersectionObserverCallback) {}

			observe(target: Element) {
				const bounds = target.getBoundingClientRect();

				this.callback(
					[
						{
							target,
							isIntersecting: true,
							intersectionRatio: 1,
							boundingClientRect: bounds,
							intersectionRect: bounds,
							rootBounds: null,
							time: 0,
						},
					],
					this,
				);
			}

			unobserve() {}

			disconnect() {}

			takeRecords() {
				return [];
			}

			readonly root = null;

			readonly rootMargin = "0px";

			readonly thresholds = [0];
		};

		try {
			render(<LandingPage />);

			const walkthrough = screen.getByRole("region", { name: "How your agent reaches theirs." });
			const second = within(walkthrough).getByRole("button", { name: /It asks that agent directly/ });

			expect(second).not.toHaveAttribute("aria-current");

			act(() => vi.advanceTimersByTime(5000));

			expect(second).toHaveAttribute("aria-current", "step");
		} finally {
			globalThis.IntersectionObserver = original;
			vi.useRealTimers();
		}
	});
});
