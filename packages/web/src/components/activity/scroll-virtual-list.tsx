import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type CSSProperties,
	type ReactNode,
	type RefObject,
} from "react";
import { PullToRefresh } from "@/components/motion/pull-to-refresh";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ActivityListActions = {
	hasMore?: boolean;
	loadingMore?: boolean;
	olderError?: boolean;
	onLoadMore?: () => void;
	onRefresh?: () => Promise<void>;
};

/** The Activity virtual list, measured against its own scroll area. */
export function ScrollVirtualList<T extends { id: string }>({
	items,
	renderItem,
	label,
	estimateSize = 112,
	gap = 0,
	scrollRef,
	hasMore,
	loadingMore,
	olderError,
	onLoadMore,
	onRefresh,
	onVisibleItemsChange,
	statusContent,
	preserveScrollPosition = false,
	scrollResetKey = "",
	hideScrollbar = false,
	emptyMessage = "No activity yet.",
}: {
	items: T[];
	renderItem: (item: T) => ReactNode;
	label: string;
	estimateSize?: number;
	gap?: number;
	scrollRef?: RefObject<HTMLElement | null>;
	hideScrollbar?: boolean;
	emptyMessage?: string;
	statusContent?: ReactNode;
	preserveScrollPosition?: boolean;
	scrollResetKey?: string;
	onVisibleItemsChange?: (items: T[]) => void;
} & ActivityListActions) {
	"use no memo";
	const localScrollElement = useRef<HTMLElement>(null);
	const scrollElement = scrollRef ?? localScrollElement;
	const sentinel = useRef<HTMLDivElement>(null);
	const [atTop, setAtTop] = useState(true);
	useLayoutEffect(() => {
		const element = scrollElement.current;

		if (!element) return;
		const update = () => setAtTop(element.scrollTop < 1);
		update();
		element.addEventListener("scroll", update, { passive: true });

		return () => element.removeEventListener("scroll", update);
	}, [scrollElement]);

	const automaticLoadingPaused = useLoadOlder(scrollElement, sentinel, items.length, scrollResetKey, {
		hasMore,
		loadingMore,
		olderError,
		onLoadMore,
	});

	const [focusedId, setFocusedId] = useState<string | null>(null);
	const focusedIndex = items.findIndex((item) => item.id === focusedId);
	const getItemKey = useCallback((index: number) => items[index].id, [items]);
	const previousReset = useRef(scrollResetKey);
	useLayoutEffect(() => {
		previousReset.current = scrollResetKey;
	}, [scrollResetKey]);

	// oxlint-disable-next-line react/incompatible-library -- This component opts out of React Compiler; scroll updates must read current virtualizer state.
	const virtualizer = useVirtualizer<HTMLElement, HTMLLIElement>({
		count: items.length,
		gap,
		getScrollElement: () => scrollElement.current,
		getItemKey,
		// TanStack retains the first visible keyed row when history is inserted above it.
		// At the top, show arrivals immediately; farther down, keep the reader on their current row.
		anchorTo: preserveScrollPosition && !atTop && previousReset.current === scrollResetKey ? "end" : "start",
		followOnAppend: false,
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

	const visibleRows = virtualizer
		.getVirtualItems()
		.filter(
			(row) =>
				row.end > (virtualizer.scrollOffset ?? 0) &&
				row.start < (virtualizer.scrollOffset ?? 0) + (virtualizer.scrollRect?.height ?? 0),
		);

	const visibleKey = JSON.stringify(visibleRows.map((row) => items[row.index].id));
	useEffect(() => {
		const ids = new Set<string>(JSON.parse(visibleKey));
		onVisibleItemsChange?.(items.filter((item) => ids.has(item.id)));
	}, [visibleKey, items, onVisibleItemsChange]);

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<ActivityScroller
				scrollElement={scrollElement}
				label={label}
				onRefresh={onRefresh}
				scrolling={virtualizer.isScrolling}
				hideScrollbar={hideScrollbar}
			>
				{statusContent}
				{!statusContent && !items.length && !hasMore && (
					<p className="p-5 text-sm text-muted-foreground">{emptyMessage}</p>
				)}
				<ul
					aria-label={label}
					className="relative h-[var(--virtual-height)] min-w-0 [overflow-anchor:none]"
					style={
						// SAFETY: CSS custom properties are not in React.CSSProperties; --virtual-height is consumed by h-[var(--virtual-height)] above.
						{ "--virtual-height": `${virtualizer.getTotalSize()}px` } as CSSProperties
					}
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
								className="absolute top-0 left-0 w-full translate-y-[var(--virtual-y)]"
								style={
									// SAFETY: CSS custom properties are not in React.CSSProperties; --virtual-y is consumed by translate-y-[var(--virtual-y)] above.
									{ "--virtual-y": `${row.start}px` } as CSSProperties
								}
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
				<ActivityFooter
					automaticLoadingPaused={automaticLoadingPaused}
					sentinel={sentinel}
					hasMore={hasMore}
					loadingMore={loadingMore}
					olderError={olderError}
					onLoadMore={onLoadMore}
				/>
			</ActivityScroller>
		</div>
	);
}

function useLoadOlder(
	scrollElement: RefObject<HTMLElement | null>,
	sentinel: RefObject<HTMLDivElement | null>,
	count: number,
	resetKey: string,
	{ hasMore, loadingMore, olderError, onLoadMore }: ActivityListActions,
) {
	const [attempt, setAttempt] = useState<{ count: number; resetKey: string } | null>(null);
	// A page must add visible rows before the sentinel can request another automatically.
	const paused = attempt?.count === count && attempt.resetKey === resetKey;
	useEffect(() => {
		const node = sentinel.current;

		if (!node || !hasMore || loadingMore || olderError || !onLoadMore || paused) return;
		let requested = false;

		const observer = new IntersectionObserver(
			([entry]) => {
				if (entry.isIntersecting && !node.closest("[inert]") && !requested) {
					requested = true;
					setAttempt({ count, resetKey });
					onLoadMore();
				}
			},
			{ root: scrollElement.current, rootMargin: "200px" },
		);

		observer.observe(node);

		return () => observer.disconnect();
	}, [count, resetKey, paused, hasMore, loadingMore, olderError, onLoadMore, scrollElement, sentinel]);

	return paused;
}

function ActivityFooter({
	sentinel,
	hasMore,
	loadingMore,
	olderError,
	onLoadMore,
	automaticLoadingPaused,
}: ActivityListActions & { sentinel: RefObject<HTMLDivElement | null>; automaticLoadingPaused: boolean }) {
	if (olderError)
		return (
			<div className="p-3 text-center">
				<Button variant="outline" onClick={onLoadMore}>
					Retry loading older activity
				</Button>
			</div>
		);

	if (!hasMore) return null;

	return (
		<div
			ref={sentinel}
			aria-label="Loading older activity"
			className="flex h-12 items-center justify-center text-xs text-muted-foreground"
		>
			{loadingMore ? (
				"Loading older activity…"
			) : automaticLoadingPaused ? (
				<Button variant="outline" onClick={onLoadMore}>
					Load older activity
				</Button>
			) : null}
		</div>
	);
}

function ActivityScroller({
	scrollElement,
	label,
	onRefresh,
	scrolling,
	hideScrollbar,
	children,
}: {
	scrollElement: RefObject<HTMLElement | null>;
	label: string;
	onRefresh?: () => Promise<void>;
	scrolling: boolean;
	hideScrollbar: boolean;
	children: ReactNode;
}) {
	const className = cn(
		"scroll-fade-y min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
		hideScrollbar
			? "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
			: "scrollbar-subtle activity-scrollbar [scrollbar-gutter:stable]",
	);

	if (onRefresh)
		return (
			<PullToRefresh
				scrollRef={scrollElement}
				ariaLabel={`Scrollable ${label.toLowerCase()}`}
				refreshLabel="Refresh activity"
				onRefresh={onRefresh}
				scrolling={scrolling}
				className={className}
			>
				{children}
			</PullToRefresh>
		);

	/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- The virtual scroll region supports keyboard scrolling and focus restoration. */
	return (
		<section
			tabIndex={0}
			ref={scrollElement}
			aria-label={`Scrollable ${label.toLowerCase()}`}
			className={cn("[overflow-anchor:none]", className)}
		>
			{children}
		</section>
	);
}

/* oxlint-enable jsx-a11y/no-noninteractive-tabindex */
