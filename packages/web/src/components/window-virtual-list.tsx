import { defaultRangeExtractor, useWindowVirtualizer } from "@tanstack/react-virtual";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Uses the page scroll, with measured rows and stable item identities. */
export function WindowVirtualList<T extends { id: string }>({
	items,
	renderItem,
	label,
	estimateSize = 240,
	gap = 12,
}: {
	items: T[];
	renderItem: (item: T) => ReactNode;
	label: string;
	estimateSize?: number;
	gap?: number;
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
		estimateSize: () => estimateSize,
		getItemKey,
		overscan: 4,
		scrollMargin,
		enabled: virtualized,
		rangeExtractor: (range) => {
			const indexes = defaultRangeExtractor(range);

			// Retain focus and adjacent Tab targets even outside the visible range.
			const focusRange =
				focusedIndex < 0
					? []
					: [focusedIndex - 1, focusedIndex, focusedIndex + 1].filter(
							(index) => index >= 0 && index < items.length,
						);

			return [...new Set([...indexes, ...focusRange])].sort((a, b) => a - b);
		},
	});

	return (
		<ul
			ref={container}
			aria-label={label}
			className="relative flex min-w-0 flex-col gap-(--virtual-gap) h-(--virtual-height) [overflow-anchor:var(--virtual-anchor)]"
			style={
				// SAFETY: These CSS custom properties are consumed by the matching utility classes and inherited row padding.
				{
					"--virtual-gap": `${gap}px`,
					"--virtual-height": virtualized ? `${virtualizer.getTotalSize()}px` : "auto",
					"--virtual-anchor": virtualized ? "none" : "auto",
				} as CSSProperties
			}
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
								className="absolute top-0 left-0 w-full translate-y-(--virtual-y) pb-(--virtual-gap)"
								// SAFETY: The --virtual-y custom property supplies the row offset to the translate utility above.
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
