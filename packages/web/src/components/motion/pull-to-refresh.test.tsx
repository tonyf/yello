import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PullToRefresh } from "@/components/motion/pull-to-refresh";

function Harness({ refresh }: { refresh: () => Promise<void> }) {
	return (
		<PullToRefresh onRefresh={refresh}>
			<a href="/chat">Open chat</a>
			<p>Feed content</p>
		</PullToRefresh>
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
	const node = screen.getByRole("region");
	node.scrollTo = vi.fn();
	node.scrollTop = 40;
	fireEvent.touchStart(node, { touches: [{ clientX: 100, clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientX: 100, clientY: 300 }] });
	fireEvent.touchEnd(node);
	expect(refresh).not.toHaveBeenCalled();
	node.scrollTop = 0;
	fireEvent.touchStart(node, { touches: [{ clientX: 100, clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientX: 100, clientY: 150 }] });
	fireEvent.touchEnd(node);
	expect(refresh).not.toHaveBeenCalled();
	fireEvent.touchStart(node, { touches: [{ clientX: 100, clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientX: 100, clientY: 250 }] });
	expect(node).toHaveAttribute("data-state", "ready");
	fireEvent.touchEnd(node);
	fireEvent.touchStart(node, { touches: [{ clientX: 100, clientY: 100 }] });
	fireEvent.touchMove(node, { touches: [{ clientX: 100, clientY: 300 }] });
	fireEvent.touchEnd(node);
	expect(refresh).toHaveBeenCalledOnce();
	expect(node).toHaveAttribute("data-state", "refreshing");
	await act(async () => finish());
	expect(node).toHaveAttribute("data-state", "idle");
});

it("reports refresh failures through the keyboard action", async () => {
	const refresh = vi.fn().mockRejectedValue(new Error("offline"));
	render(<Harness refresh={refresh} />);
	const node = screen.getByRole("region");

	await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh content" })));
	expect(refresh).toHaveBeenCalledOnce();
	expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh");
	expect(node).toHaveAttribute("data-state", "idle");
});

it("cancels ready pulls on touch cancellation, reversal, horizontal movement, and multitouch", () => {
	const refresh = vi.fn();
	render(<Harness refresh={refresh} />);
	const node = screen.getByRole("region");

	for (const cancel of [
		() => fireEvent.touchCancel(node),
		() => fireEvent.touchMove(node, { touches: [{ clientX: 100, clientY: 90 }] }),
		() => fireEvent.touchMove(node, { touches: [{ clientX: 400, clientY: 200 }] }),
		() =>
			fireEvent.touchMove(node, {
				touches: [
					{ clientX: 100, clientY: 250 },
					{ clientX: 200, clientY: 250 },
				],
			}),
	]) {
		fireEvent.touchStart(node, { touches: [{ clientX: 100, clientY: 100 }] });
		fireEvent.touchMove(node, { touches: [{ clientX: 100, clientY: 250 }] });
		expect(node).toHaveAttribute("data-state", "ready");
		cancel();
		fireEvent.touchEnd(node);
		expect(node).toHaveAttribute("data-state", "idle");
	}

	expect(refresh).not.toHaveBeenCalled();
});

it("ignores mouse drags and preserves card clicks", () => {
	const refresh = vi.fn();
	const click = vi.fn();
	render(
		<PullToRefresh onRefresh={refresh}>
			<a href="#chat" onClick={click}>
				Open chat
			</a>
		</PullToRefresh>,
	);
	const node = screen.getByRole("region");
	const link = screen.getByRole("link");

	for (const [type, y] of [
		["pointerdown", 100],
		["pointermove", 300],
		["pointerup", 300],
	] as const) {
		const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 100, clientY: y, button: 0 });
		Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
		fireEvent(link, event);
	}

	expect(node).toHaveAttribute("data-state", "idle");
	expect(refresh).not.toHaveBeenCalled();
	fireEvent.click(link);
	expect(click).toHaveBeenCalledOnce();
});

it("refreshes on completed top-edge wheel overscroll, but not ordinary scrolling or short pulls", async () => {
	vi.useFakeTimers();
	const refresh = vi.fn().mockResolvedValue(undefined);
	render(<Harness refresh={refresh} />);
	const node = screen.getByRole("region");
	node.scrollTo = vi.fn();
	node.scrollTop = 100;
	fireEvent.wheel(node, { deltaY: -200 });
	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(refresh).not.toHaveBeenCalled();
	node.scrollTop = 0;
	fireEvent.wheel(node, { deltaY: -30 });
	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(refresh).not.toHaveBeenCalled();
	fireEvent.wheel(node, { deltaY: -150 });
	expect(node).toHaveAttribute("data-state", "ready");
	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(refresh).toHaveBeenCalledOnce();
	expect(node).toHaveAttribute("data-state", "idle");
});

it("releases a wheel pull after the parent renders with a new refresh callback", async () => {
	vi.useFakeTimers();
	const first = vi.fn().mockResolvedValue(undefined);
	const latest = vi.fn().mockResolvedValue(undefined);
	const view = render(<Harness refresh={first} />);
	const node = screen.getByRole("region");
	node.scrollTo = vi.fn();
	fireEvent.wheel(node, { deltaY: -150 });
	expect(node).toHaveAttribute("data-state", "ready");
	view.rerender(<Harness refresh={latest} />);
	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(latest).toHaveBeenCalledOnce();
	expect(first).not.toHaveBeenCalled();
	expect(node).toHaveAttribute("data-state", "idle");
});

it("releases during a decaying trackpad momentum tail without refreshing twice", async () => {
	vi.useFakeTimers();
	const refresh = vi.fn().mockResolvedValue(undefined);
	render(<Harness refresh={refresh} />);
	const node = screen.getByRole("region");
	node.scrollTo = vi.fn();

	for (const deltaY of [-35, -65, -80, -60, -35, -18, -8, -3]) {
		fireEvent.wheel(node, { deltaY });
		await act(() => vi.advanceTimersByTimeAsync(16));
	}

	for (let i = 0; i < 40; i++) {
		fireEvent.wheel(node, { deltaY: -1 });
		await act(() => vi.advanceTimersByTimeAsync(16));
	}

	expect(refresh).toHaveBeenCalledOnce();
	expect(node).toHaveAttribute("data-state", "idle");
	await act(() => vi.advanceTimersByTimeAsync(250));
	expect(refresh).toHaveBeenCalledOnce();
});

it("keeps a gentle start responsive until the scroll actually crosses the refresh threshold", async () => {
	vi.useFakeTimers();
	const refresh = vi.fn().mockResolvedValue(undefined);
	render(<Harness refresh={refresh} />);
	const node = screen.getByRole("region");
	node.scrollTo = vi.fn();

	for (const deltaY of [-5, -4, -3, -2, -1, -1, -1, -20, -30, -40, -30]) {
		fireEvent.wheel(node, { deltaY });
		await act(() => vi.advanceTimersByTimeAsync(16));
	}

	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(refresh).toHaveBeenCalledOnce();
	expect(node).toHaveAttribute("data-state", "idle");
});

it("accepts a fresh swipe before the previous momentum tail is completely quiet", async () => {
	vi.useFakeTimers();
	const refresh = vi.fn().mockResolvedValue(undefined);
	render(<Harness refresh={refresh} />);
	const node = screen.getByRole("region");
	node.scrollTo = vi.fn();

	for (const deltaY of [-35, -65, -80, -60, -35, -18, -8, -3]) {
		fireEvent.wheel(node, { deltaY });
		await act(() => vi.advanceTimersByTimeAsync(16));
	}

	for (let i = 0; i < 12; i++) {
		fireEvent.wheel(node, { deltaY: -1 });
		await act(() => vi.advanceTimersByTimeAsync(16));
	}

	expect(refresh).toHaveBeenCalledOnce();

	for (const deltaY of [-2, -4, -8, -20, -45, -60, -50, -30]) {
		fireEvent.wheel(node, { deltaY });
		await act(() => vi.advanceTimersByTimeAsync(16));
	}

	await act(() => vi.advanceTimersByTimeAsync(200));
	expect(refresh).toHaveBeenCalledTimes(2);
	expect(node).toHaveAttribute("data-state", "idle");
});
