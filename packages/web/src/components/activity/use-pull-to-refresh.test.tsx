import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePullToRefresh } from "./use-pull-to-refresh";

function Harness({ refresh }: { refresh: () => Promise<void> }) {
	const ref = useRef<HTMLDivElement>(null);
	const pull = usePullToRefresh(ref, refresh);

	return (
		<div ref={ref} data-testid="scroll">
			<output>{pull.refreshing ? "refreshing" : pull.failed ? "failed" : pull.ready ? "ready" : "idle"}</output>
		</div>
	);
}

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

it("requires a top-edge pull, cancels short gestures, and refreshes once per completed pull", async () => {
	let finish = () => {};

	const refresh = vi.fn(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);

	render(<Harness refresh={refresh} />);
	const node = screen.getByTestId("scroll");
	node.scrollTo = vi.fn();
	node.scrollTop = 40;
	fireEvent.touchStart(node, { touches: [{ clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientY: 300 }] });
	fireEvent.touchEnd(node);
	expect(refresh).not.toHaveBeenCalled();
	node.scrollTop = 0;
	fireEvent.touchStart(node, { touches: [{ clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientY: 150 }] });
	fireEvent.touchEnd(node);
	expect(refresh).not.toHaveBeenCalled();
	fireEvent.touchStart(node, { touches: [{ clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientY: 250 }] });
	expect(screen.getByText("ready")).toBeInTheDocument();
	fireEvent.touchEnd(node);
	fireEvent.touchStart(node, { touches: [{ clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientY: 300 }] });
	fireEvent.touchEnd(node);
	expect(refresh).toHaveBeenCalledOnce();
	expect(screen.getByText("refreshing")).toBeInTheDocument();
	await act(async () => finish());
	expect(screen.getByText("idle")).toBeInTheDocument();
});

it("supports trackpad overscroll, reports refresh errors, and cancels its release timer on unmount", async () => {
	vi.useFakeTimers();
	const refresh = vi.fn().mockRejectedValue(new Error("offline"));
	const view = render(<Harness refresh={refresh} />);
	const node = screen.getByTestId("scroll");
	node.scrollTo = vi.fn();
	fireEvent.wheel(node, { deltaY: -200, cancelable: true });
	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(refresh).toHaveBeenCalledOnce();
	expect(screen.getByText("failed")).toBeInTheDocument();
	fireEvent.wheel(node, { deltaY: -200, cancelable: true });
	view.unmount();
	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(refresh).toHaveBeenCalledOnce();
});
