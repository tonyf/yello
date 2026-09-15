import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { usePullToRefresh } from "./use-pull-to-refresh";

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
} & ActivityListActions) {
	"use no memo";
	const localScrollElement = useRef<HTMLElement>(null);
	const scrollElement = scrollRef ?? localScrollElement;
	const pull = usePullToRefresh(scrollElement, onRefresh);
	const sentinel = useRef<HTMLDivElement>(null);
	useLoadOlder(scrollElement, sentinel, items.length, { hasMore, loadingMore, olderError, onLoadMore });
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
		<div className="relative flex min-h-0 flex-1 flex-col">
			<section
				ref={scrollElement}
				style={{ overflowAnchor: "none" }}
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
				{onRefresh && <RefreshControl pull={pull} />}
				{!items.length && !hasMore && (
					<p className="rounded-2xl border p-5 text-sm text-muted-foreground">{emptyMessage}</p>
				)}
				<ul
					aria-label={label}
					className="relative min-w-0"
					style={{
						height: virtualizer.getTotalSize(),
						overflowAnchor: "none",
						transform: pull.distance ? `translateY(${pull.distance}px)` : undefined,
					}}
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
				{pull.failed && (
					<p role="alert" className="p-3 text-center text-sm text-destructive">
						Could not refresh. Pull again to retry.
					</p>
				)}
				<ActivityFooter
					sentinel={sentinel}
					hasMore={hasMore}
					loadingMore={loadingMore}
					olderError={olderError}
					onLoadMore={onLoadMore}
				/>
			</section>
		</div>
	);
}
/* oxlint-enable jsx-a11y/no-noninteractive-tabindex */

function useLoadOlder(
	scrollElement: RefObject<HTMLElement | null>,
	sentinel: RefObject<HTMLDivElement | null>,
	count: number,
	{ hasMore, loadingMore, olderError, onLoadMore }: ActivityListActions,
) {
	useEffect(() => {
		const node = sentinel.current;

		if (!node || !hasMore || loadingMore || olderError || !onLoadMore) return;

		const observer = new IntersectionObserver(
			([entry]) => {
				if (entry.isIntersecting && !node.closest("[inert]")) onLoadMore();
			},
			{ root: scrollElement.current, rootMargin: "200px" },
		);

		observer.observe(node);

		return () => observer.disconnect();
	}, [count, hasMore, loadingMore, olderError, onLoadMore, scrollElement, sentinel]);
}

function RefreshControl({ pull }: { pull: ReturnType<typeof usePullToRefresh> }) {
	return (
		<Button
			variant="secondary"
			size="sm"
			onClick={() => void pull.refresh()}
			disabled={pull.refreshing}
			className={cn(
				"z-40 mx-auto gap-2 shadow-sm",
				pull.distance > 0 || pull.refreshing ? "absolute inset-x-0 top-2 w-fit" : "sr-only focus:not-sr-only",
			)}
			aria-label="Refresh activity"
		>
			{pull.refreshing ? (
				<RefreshCwIcon className="size-4 motion-safe:animate-spin" />
			) : (
				<ArrowDownIcon className="size-4" />
			)}
			<output>{pull.refreshing ? "Refreshing…" : pull.ready ? "Release to refresh" : "Pull to refresh"}</output>
		</Button>
	);
}

function ActivityFooter({
	sentinel,
	hasMore,
	loadingMore,
	olderError,
	onLoadMore,
}: ActivityListActions & { sentinel: RefObject<HTMLDivElement | null> }) {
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
			{loadingMore ? "Loading older activity…" : null}
		</div>
	);
}
