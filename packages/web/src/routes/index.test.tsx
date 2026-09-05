import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, test, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: unknown) => options,
	Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

vi.mock("@/components/ui/theme-provider", () => ({
	useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));

const { LandingPage } = await import("@/routes/index");

describe("landing relationship copy", () => {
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
});
