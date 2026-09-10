import { render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { CodeBlock } from "./code-block";

test("highlights setup commands without WebAssembly compilation", async () => {
	const compile = vi.spyOn(WebAssembly, "compile").mockRejectedValue(new Error("Blocked by CSP"));
	const instantiate = vi.spyOn(WebAssembly, "instantiate").mockRejectedValue(new Error("Blocked by CSP"));

	try {
		const { container } = render(<CodeBlock code="yello login --agent" lang="bash" />);
		expect(screen.getByText("yello login --agent")).toBeInTheDocument();
		await waitFor(() => expect(container.querySelector("pre.shiki")).not.toBeNull());
		expect(container.textContent).toBe("yello login --agent");
		expect(compile).not.toHaveBeenCalled();
		expect(instantiate).not.toHaveBeenCalled();
	} finally {
		compile.mockRestore();
		instantiate.mockRestore();
	}
});
