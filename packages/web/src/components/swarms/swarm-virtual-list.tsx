import { defaultRangeExtractor, useWindowVirtualizer } from "@tanstack/react-virtual";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Uses the page scroll, with measured rows for Markdown and expanding threads. */
export function SwarmVirtualList<T extends { id: string }>({
	items,
	renderItem,
	label,
}: {
	items: T[];
	renderItem: (item: T) => ReactNode;
	label: string;
}) {
	"use no memo";
	const container = useRef<HTMLUListElement>(null);
	const [scrollMargin, setScrollMargin] = useState(0);
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const virtualized = items.length > 10;
	useLayoutEffect(() => {
		const element = container.current;

		if (!element || !virtualized) return;
		const measure = () => setScrollMargin(element.getBoundingClientRect().top + window.scrollY);
		measure();
		const observer = new ResizeObserver(measure);
		// Composer growth, responsive headers, and other threads can change this offset.
		let parent: HTMLElement | null = element;

		while (parent) {
			observer.observe(parent);
			parent = parent.parentElement;
		}

		window.addEventListener("resize", measure);

		return () => {
			observer.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, [virtualized]);
	const getItemKey = useCallback((index: number) => items[index].id, [items]);
	const focusedIndex = items.findIndex((item) => item.id === focusedId);

	const virtualizer = useWindowVirtualizer<HTMLLIElement>({
		count: items.length,
		estimateSize: () => 240,
		getItemKey,
		overscan: 4,
		scrollMargin,
		enabled: virtualized,
		rangeExtractor: (range) => {
			const indexes = defaultRangeExtractor(range);

			// Keep a keyboard-focused composer mounted even when it scrolls off screen.
			return focusedIndex < 0 ? indexes : [...new Set([...indexes, focusedIndex])].sort((a, b) => a - b);
		},
	});

	return (
		<ul
			ref={container}
			aria-label={label}
			className="relative flex min-w-0 flex-col gap-3 h-[var(--virtual-height)] [overflow-anchor:none]"
			// SAFETY: CSS custom properties are not in React.CSSProperties; the --virtual-height key is consumed by h-[var(--virtual-height)] above.
			style={virtualized ? ({ "--virtual-height": `${virtualizer.getTotalSize()}px` } as CSSProperties) : undefined}
		>
			{virtualized
				? virtualizer.getVirtualItems().map((row) => {
						const item = items[row.index];

						return (
							<li
								key={item.id}
								aria-posinset={row.index + 1}
								aria-setsize={items.length}
								data-index={row.index}
								ref={virtualizer.measureElement}
								className="absolute top-0 left-0 w-full translate-y-[var(--virtual-y)] pb-3"
								// SAFETY: CSS custom properties are not in React.CSSProperties; --virtual-y is consumed by translate-y-[var(--virtual-y)] above.
								style={{ "--virtual-y": `${row.start - scrollMargin}px` } as CSSProperties}
								onFocusCapture={() => setFocusedId(item.id)}
								onBlurCapture={(event) => {
									if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
								}}
							>
								{renderItem(item)}
							</li>
						);
					})
				: items.map((item) => <li key={item.id}>{renderItem(item)}</li>)}
		</ul>
	);
}
