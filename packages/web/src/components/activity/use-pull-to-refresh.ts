import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const THRESHOLD = 64;

/** Preserve native scrolling; only capture an outward pull that starts at the top. */
export function usePullToRefresh(scrollRef: RefObject<HTMLElement | null>, onRefresh?: () => Promise<void>) {
	const [distance, setDistance] = useState(0);
	const [refreshing, setRefreshing] = useState(false);
	const [failed, setFailed] = useState(false);
	const busy = useRef(false);

	const refresh = useCallback(async () => {
		if (!onRefresh || busy.current) return;
		busy.current = true;
		setRefreshing(true);
		setFailed(false);
		setDistance(0);

		try {
			await onRefresh();
			scrollRef.current?.scrollTo({ top: 0, behavior: "instant" });
		} catch {
			setFailed(true);
		} finally {
			busy.current = false;
			setRefreshing(false);
		}
	}, [onRefresh, scrollRef]);

	useEffect(() => {
		const node = scrollRef.current;

		if (!node || !onRefresh) return;
		let start: number | null = null;
		let pull = 0;
		let wheelTimer: ReturnType<typeof setTimeout> | undefined;

		const update = (value: number) => {
			pull = Math.min(96, Math.max(0, value));
			setDistance(pull);
		};

		const cancel = () => {
			start = null;
			clearTimeout(wheelTimer);
			update(0);
		};

		const release = () => {
			const ready = pull >= THRESHOLD;
			cancel();

			if (ready) void refresh();
		};

		const touchStart = (event: TouchEvent) => {
			start = !busy.current && node.scrollTop <= 0 && event.touches.length === 1 ? event.touches[0].clientY : null;
		};

		const touchMove = (event: TouchEvent) => {
			if (start === null || event.touches.length !== 1) return;
			const delta = event.touches[0].clientY - start;

			if (delta <= 0) {
				cancel();

				return;
			}

			if (event.cancelable) event.preventDefault();
			update(delta / 2);
		};

		const wheel = (event: WheelEvent) => {
			if (busy.current || event.ctrlKey || event.deltaY >= 0 || node.scrollTop > 0) {
				cancel();

				return;
			}

			if (event.cancelable) event.preventDefault();
			update(pull + Math.abs(event.deltaY) * (event.deltaMode === 1 ? 8 : 0.4));
			clearTimeout(wheelTimer);
			wheelTimer = setTimeout(release, 180);
		};

		node.addEventListener("touchstart", touchStart, { passive: true });
		node.addEventListener("touchmove", touchMove, { passive: false });
		node.addEventListener("touchend", release);
		node.addEventListener("touchcancel", cancel);
		node.addEventListener("wheel", wheel, { passive: false });

		return () => {
			clearTimeout(wheelTimer);
			node.removeEventListener("touchstart", touchStart);
			node.removeEventListener("touchmove", touchMove);
			node.removeEventListener("touchend", release);
			node.removeEventListener("touchcancel", cancel);
			node.removeEventListener("wheel", wheel);
		};
	}, [scrollRef, onRefresh, refresh]);

	return { distance, refreshing, failed, refresh, ready: distance >= THRESHOLD };
}
