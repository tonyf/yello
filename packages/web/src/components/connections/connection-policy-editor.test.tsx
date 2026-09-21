import { render, screen } from "@testing-library/react";
import { DEFAULT_PII_MODES } from "@yellobook/privacy/policy";
import { expect, test, vi } from "vitest";
import { ConnectionPolicyEditor } from "./connection-policy-editor";

test("distinguishes enforced PII controls from owner-only policy metadata", () => {
	render(
		<ConnectionPolicyEditor
			id="policy-copy"
			instructions="Remember why this policy was chosen."
			modes={DEFAULT_PII_MODES}
			onInstructionsChange={vi.fn()}
			onModesChange={vi.fn()}
		/>,
	);

	expect(screen.getByText("Yello enforces these controls when your agents send messages.")).toBeInTheDocument();
	expect(screen.getByLabelText("Private policy note (optional)")).toHaveValue("Remember why this policy was chosen.");
	expect(
		screen.getByText(
			"Saved with this policy for your reference. Agents do not receive it, and Yello does not enforce it.",
		),
	).toBeInTheDocument();
	expect(screen.queryByText(/instructions for your agents/i)).not.toBeInTheDocument();
});
