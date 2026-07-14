import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { ModalFrame, useModalSize } from "./modal-frame";

let destroy: (() => void) | null = null;

afterEach(async () => {
	await act(async () => destroy?.());
	destroy = null;
});

function Harness() {
	const size = useModalSize(72);
	return (
		<ModalFrame title="Discovery" width={size.width} tooSmall={size.tooSmall}>
			<text>Directory results</text>
		</ModalFrame>
	);
}

describe("ModalFrame", () => {
	test("renders a resize instruction instead of overflowing a small terminal", async () => {
		const result = await testRender(<Harness />, { width: 30, height: 10 });
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		expect(result.captureCharFrame()).toContain("Resize the terminal");
		expect(result.captureCharFrame()).not.toContain("Directory results");
	});

	test("renders overlay content at a normal terminal size", async () => {
		const result = await testRender(<Harness />, { width: 90, height: 30 });
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		expect(result.captureCharFrame()).toContain("Directory results");
	});

	test("fits and renders resize guidance below 28 columns", async () => {
		const result = await testRender(<Harness />, { width: 20, height: 18 });
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		const frame = result.captureCharFrame();
		expect(frame).toContain("Resize");
		expect(frame).toContain("╭");
		expect(frame).toContain("╮");
		expect(frame).not.toContain("Directory results");
	});
});
