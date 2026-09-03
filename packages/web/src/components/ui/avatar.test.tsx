import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar";

describe("Avatar", () => {
	test("clips avatar content without clipping overlay badges", () => {
		render(
			<Avatar data-testid="avatar">
				<AvatarFallback>TF</AvatarFallback>
				<AvatarBadge aria-label="Online" />
			</Avatar>,
		);

		expect(screen.getByTestId("avatar")).not.toHaveClass("overflow-hidden");
		expect(screen.getByText("TF")).toHaveClass("overflow-hidden");
		expect(screen.getByLabelText("Online")).toBeInTheDocument();
	});
});
