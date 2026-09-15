import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";

/** The Activity virtual list, measured against its own scroll area. */
export function ScrollVirtualList<T extends { id: string }>({
	items,
	renderItem,
	label,
	estimateSize = 112,
	gap = 0,
	scrollRef,
	footer,
	hideScrollbar = false,
}: {
	items: T[];
	renderItem: (item: T) => ReactNode;
	label: string;
	estimateSize?: number;
	gap?: number;
	scrollRef?: RefObject<HTMLElement | null>;
	footer?: ReactNode;
	hideScrollbar?: boolean;
}) {
	"use no memo";
	const localScrollElement = useRef<HTMLElement>(null);
	const scrollElement = scrollRef ?? localScrollElement;
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const focusedIndex = items.findIndex((item) => item.id === focusedId);
	const getItemKey = useCallback((index: number) => items[index].id, [items]);

	// oxlint-disable-next-line react/incompatible-library -- This component opts out of React Compiler; scroll updates must read current virtualizer state.
	const virtualizer = useVirtualizer<HTMLElement, HTMLLIElement>({
		count: items.length,
		gap,
		getScrollElement: () => scrollElement.current,
		getItemKey,
		estimateSize: () => estimateSize,
		overscan: 4,
		rangeExtractor: (range) => {
			const nearby = defaultRangeExtractor(range);

			const focusRange =
				focusedIndex < 0
					? []
					: [focusedIndex - 1, focusedIndex, focusedIndex + 1].filter(
							(index) => index >= 0 && index < items.length,
						);

			return [...new Set([...nearby, ...focusRange])].sort((a, b) => a - b);
		},
	});

	/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- A named scroll region needs keyboard focus for native arrow/Page Up/Page Down scrolling. */
	return (
		<section
			ref={scrollElement}
			aria-label={`Scrollable ${label.toLowerCase()}`}
			tabIndex={0}
			data-scrolling={virtualizer.isScrolling || undefined}
			className={cn(
				"scroll-fade-y min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
				hideScrollbar
					? "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
					: "scrollbar-subtle activity-scrollbar [scrollbar-gutter:stable]",
			)}
		>
			<ul
				aria-label={label}
				className="relative min-w-0"
				style={{ height: virtualizer.getTotalSize(), overflowAnchor: "none" }}
			>
				{virtualizer.getVirtualItems().map((row) => {
					const item = items[row.index];

					return (
						<li
							key={item.id}
							ref={virtualizer.measureElement}
							data-index={row.index}
							aria-posinset={row.index + 1}
							aria-setsize={items.length}
							className="absolute top-0 left-0 w-full"
							style={{ transform: `translateY(${row.start}px)` }}
							onFocusCapture={() => setFocusedId(item.id)}
							onBlurCapture={(event) => {
								if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
							}}
						>
							{renderItem(item)}
						</li>
					);
				})}
			</ul>
			{footer}
		</section>
	);
}
/* oxlint-enable jsx-a11y/no-noninteractive-tabindex */
