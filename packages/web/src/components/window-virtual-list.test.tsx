import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WindowVirtualList } from "./window-virtual-list";

const items = Array.from({ length: 2_000 }, (_, index) => ({ id: `item-${index}`, name: `Item ${index}` }));

const originalScroll = Object.getOwnPropertyDescriptor(window, "scrollY")!;

let scroll = 0;

beforeEach(() => {
	scroll = 0;
	Object.defineProperty(window, "scrollY", { configurable: true, get: () => scroll });
	vi.spyOn(window, "scrollTo").mockImplementation(() => {});
	// jsdom has no layout. Give the real virtualizer a list offset and measured rows.
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
		return this.matches("li[data-index]") ? 60 : 0;
	});
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		return new DOMRect(0, (this.tagName === "UL" ? 200 : 0) - scroll, 600, this.offsetHeight);
	});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	Object.defineProperty(window, "scrollY", originalScroll);
});

function scrollTo(offset: number) {
	act(() => {
		scroll = offset;
		window.dispatchEvent(new Event("scroll"));
	});
}

function list() {
	return screen.getByRole("list", { name: "Messages" });
}

function renderList() {
	return render(
		<WindowVirtualList
			items={items}
			label="Messages"
			estimateSize={60}
			gap={0}
			renderItem={(item) => <button>{item.name}</button>}
		/>,
	);
}

it("keeps a 2,000-item page list bounded and reaches the last item by scrolling", () => {
	renderList();
	expect(within(list()).getAllByRole("listitem").length).toBeLessThan(40);
	expect(screen.getByRole("button", { name: "Item 0" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Item 1999" })).not.toBeInTheDocument();

	scrollTo(80_000);
	expect(Number(within(list()).getAllByRole("listitem")[0].getAttribute("aria-posinset"))).toBeGreaterThan(1_000);
	expect(within(list()).getAllByRole("listitem").length).toBeLessThan(40);

	scrollTo(119_900);
	expect(screen.getByRole("button", { name: "Item 1999" })).toBeInTheDocument();
	expect(within(list()).getAllByRole("listitem").at(-1)).toHaveAttribute("aria-setsize", "2000");
	expect(within(list()).getAllByRole("listitem").length).toBeLessThan(40);
});

it("lets keyboard focus cross the rendered range and keeps it mounted when scrolled away", async () => {
	const user = userEvent.setup();
	renderList();
	const last = within(list()).getAllByRole("button").at(-1)!;
	const next = Number(last.textContent!.replace("Item ", "")) + 1;
	act(() => last.focus());
	await user.tab();
	const focused = screen.getByRole("button", { name: `Item ${next}` });
	expect(focused).toHaveFocus();

	scrollTo(80_000);
	expect(focused).toHaveFocus();
	expect(focused).toBeInTheDocument();
	expect(within(list()).getAllByRole("listitem").length).toBeLessThan(40);
});
