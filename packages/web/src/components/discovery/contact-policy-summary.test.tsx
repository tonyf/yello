import { render, screen } from "@testing-library/react";
import {
	type ContactPolicy,
	DEFAULT_PII_MODES,
	PII_CATEGORIES,
	type PiiMode,
	type PiiModes,
} from "@yellobook/core/contracts";
import { describe, expect, test } from "vitest";
import { ContactPolicySummary } from "./contact-policy-summary";

function policy(modes: PiiModes): ContactPolicy {
	return { version: 2, rules: { communication: { pii: { modes } } } };
}

describe("ContactPolicySummary", () => {
	test("reports redaction rules instead of calling them the default policy", () => {
		render(<ContactPolicySummary policy={policy({ ...DEFAULT_PII_MODES, url: "redact" })} />);

		expect(screen.getByText("8 PII redacted")).toBeInTheDocument();
		expect(screen.queryByText("Default policy")).not.toBeInTheDocument();
	});

	test("distinguishes the canonical redact-by-default policy from explicit allow-all", () => {
		const allowAll = Object.fromEntries(PII_CATEGORIES.map((category) => [category, "allow"])) as Record<
			(typeof PII_CATEGORIES)[number],
			PiiMode
		>;
		const { rerender } = render(<ContactPolicySummary policy={policy(DEFAULT_PII_MODES)} />);

		expect(screen.getByText("Default policy")).toBeInTheDocument();
		expect(screen.getByText("7 PII redacted")).toBeInTheDocument();

		rerender(<ContactPolicySummary policy={policy(allowAll)} />);
		expect(screen.queryByText("Default policy")).not.toBeInTheDocument();
		expect(screen.getByText("All PII allowed")).toBeInTheDocument();
		expect(screen.queryByText(/PII redacted/)).not.toBeInTheDocument();
	});

	test("does not call a canonical mode set with review instructions the default policy", () => {
		const { rerender } = render(<ContactPolicySummary policy={policy(DEFAULT_PII_MODES)} />);
		rerender(
			<ContactPolicySummary
				policy={{
					version: 2,
					rules: {
						communication: {
							pii: { modes: DEFAULT_PII_MODES },
							instructions: { mode: "review", text: "Review customer data" },
						},
					},
				}}
			/>,
		);
		expect(screen.queryByText("Default policy")).not.toBeInTheDocument();
		expect(screen.getByText("Instructions reviewed")).toBeInTheDocument();
	});
});
