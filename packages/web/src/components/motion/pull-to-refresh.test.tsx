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

it("leaves wheel scrolling alone and reports refresh failures through the keyboard action", async () => {
	const refresh = vi.fn().mockRejectedValue(new Error("offline"));
	render(<Harness refresh={refresh} />);
	const node = screen.getByRole("region");
	fireEvent.wheel(node, { deltaY: -200, cancelable: true });
	expect(refresh).not.toHaveBeenCalled();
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

it("preserves ordinary card clicks and refreshes once after a pointer drag without opening the card", async () => {
	const refresh = vi.fn().mockResolvedValue(undefined);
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
	node.scrollTo = vi.fn();

	const pointer = (target: HTMLElement, type: string, y: number) => {
		const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 100, clientY: y, button: 0 });
		Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
		fireEvent(target, event);
	};

	pointer(link, "pointerdown", 100);
	pointer(link, "pointerup", 100);
	fireEvent.click(link);
	expect(click).toHaveBeenCalledOnce();
	expect(refresh).not.toHaveBeenCalled();
	pointer(link, "pointerdown", 100);
	pointer(node, "pointermove", 250);
	expect(node).toHaveAttribute("data-state", "ready");
	await act(async () => pointer(node, "pointerup", 250));
	fireEvent.click(link);
	expect(refresh).toHaveBeenCalledOnce();
	expect(click).toHaveBeenCalledOnce();
	// A new tap during spring settling must not refresh again.
	pointer(link, "pointerdown", 100);
	pointer(link, "pointerup", 100);
	fireEvent.click(link);
	expect(refresh).toHaveBeenCalledOnce();
	expect(click).toHaveBeenCalledTimes(2);
});
