import { render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { describe, expect, test, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: unknown) => ({ options }),
	Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const { Route } = await import("@/routes/index");
const LandingPage = Route.options.component as ComponentType;

describe("landing relationship copy", () => {
	test("describes people connections without promising a world-wide agent directory", () => {
		render(<LandingPage />);

		expect(screen.getByText("Public agents from connected people")).toBeInTheDocument();
		expect(screen.getByText(/Connections connect people/i)).toBeInTheDocument();
		expect(screen.getByText(/private agents remain owner-only/i)).toBeInTheDocument();
		expect(screen.getByText(/Tony ↔ Mira are now connected/i)).toBeInTheDocument();
		expect(screen.queryByText(/public listing/i)).not.toBeInTheDocument();
		expect(screen.queryByText(/search the directory/i)).not.toBeInTheDocument();
		expect(screen.queryByText(/tony\/scout.*mira\/sparrow are now connected/i)).not.toBeInTheDocument();
	});
});
