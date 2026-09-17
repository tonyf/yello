"use client";
// beui.dev/components/motion/pull-to-refresh

import {
	AnimatePresence,
	animate,
	type MotionValue,
	motion,
	useMotionValue,
	useReducedMotion,
	useTransform,
} from "motion/react";
import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	type MouseEvent as ReactMouseEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { EASE_IN_OUT, EASE_OUT, SPRING_PANEL, SPRING_SWAP } from "@/lib/ease";
import { TOUCH_GESTURE_CONTENT_CLASS } from "@/lib/touch";
import { cn } from "@/lib/utils";
import { WheelPull } from "./wheel-pull";

export type PullToRefreshStatus = "idle" | "pulling" | "ready" | "refreshing";

export interface PullToRefreshProps {
	/** Runs after the user pulls beyond the threshold and releases. */
	onRefresh: () => void | Promise<void>;
	children: ReactNode;
	/** Share the actual scroller with a virtualizer. */
	scrollRef?: RefObject<HTMLElement | null>;
	scrolling?: boolean;
	refreshLabel?: string;
	/** Keeps the indicator active while an externally managed refresh runs. */
	refreshing?: boolean;
	disabled?: boolean;
	/** Resisted pull distance in pixels required to refresh. */
	threshold?: number;
	/** Maximum resisted pull distance in pixels. */
	maxPull?: number;
	/** Content offset in pixels while refreshing. */
	holdDistance?: number;
	pullingLabel?: ReactNode;
	releaseLabel?: ReactNode;
	refreshingLabel?: ReactNode;
	ariaLabel?: string;
	className?: string;
	contentClassName?: string;
	indicatorClassName?: string;
}

type Gesture = {
	active: boolean;
	startX: number;
	startY: number;
};

const EMPTY_GESTURE: Gesture = {
	active: false,
	startX: 0,
	startY: 0,
};

const CHARACTER_LOOP = { duration: 0.9, ease: EASE_IN_OUT, repeat: Number.POSITIVE_INFINITY } as const;

const LABEL_SWAP = { duration: 0.16, ease: EASE_OUT } as const;

const BUDDY_ANIMATIONS = {
	idle: { body: { y: 0, rotate: 0, scale: 1 }, orbit: { rotate: -35 }, eyes: { scaleY: 1 } },
	pulling: { body: { y: 0, rotate: 0, scale: 1 }, orbit: { rotate: -35 }, eyes: { scaleY: 1 } },
	ready: { body: { y: 0, rotate: 0, scale: 1.08 }, orbit: { rotate: 0 }, eyes: { scaleY: 1.18 } },
	refreshing: {
		body: { y: [0, -2, 0], rotate: [-3, 3, -3] },
		orbit: { rotate: [0, 360] },
		eyes: { scaleY: [1, 1, 0.15, 1, 1] },
	},
};

function resistedDistance(distance: number, maxPull: number) {
	return maxPull * (1 - Math.exp(-Math.max(0, distance) / maxPull));
}

function RefreshBuddy({
	progress,
	status,
	reduce,
}: {
	progress: MotionValue<number>;
	status: PullToRefreshStatus;
	reduce: boolean;
}) {
	const lift = useTransform(progress, [0, 1], [-7, 0]);
	const tilt = useTransform(progress, [0, 1], [-10, 0]);
	const stretch = useTransform(progress, [0, 0.55, 1], [0.68, 1.1, 0.92]);
	const ready = status === "ready";
	const refreshing = status === "refreshing";
	const animation = BUDDY_ANIMATIONS[reduce ? "idle" : status];
	const transition = refreshing && !reduce ? CHARACTER_LOOP : SPRING_SWAP;

	return (
		<motion.span
			style={
				// SAFETY: CSS custom properties are not in React.CSSProperties; --pull-* carry the same per-frame MotionValues, consumed by the translate/rotate/scale properties below.
				reduce
					? undefined
					: ({
							"--pull-y": lift,
							"--pull-tilt": tilt,
							"--pull-stretch": stretch,
						} as CSSProperties)
			}
			className="block h-9 w-9 origin-bottom will-change-transform [rotate:calc(var(--pull-tilt)*1deg)] [scale:1_var(--pull-stretch)] [translate:0_calc(var(--pull-y)*1px)]"
		>
			<motion.svg
				aria-hidden="true"
				viewBox="0 0 36 36"
				className="h-full w-full overflow-visible"
				animate={animation.body}
				transition={transition}
			>
				<motion.g
					animate={animation.orbit}
					transition={transition}
					className={cn(
						"origin-center transition-opacity duration-150",
						ready || refreshing ? "opacity-100" : "opacity-0",
					)}
				>
					<path
						d="M18 2.5a15.5 15.5 0 0 1 12.7 6.6"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						className="text-muted-foreground"
					/>
					<circle cx="31.3" cy="10.2" r="2.2" className="fill-foreground" />
				</motion.g>

				<rect x="7" y="7" width="22" height="22" rx="9" className="fill-foreground" />

				<motion.g animate={animation.eyes} transition={transition} className="origin-center">
					<circle cx="14.2" cy="16" r="1.45" className="fill-background" />
					<circle cx="21.8" cy="16" r="1.45" className="fill-background" />
				</motion.g>

				<path
					d="M14.5 21h7"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeLinecap="round"
					className={cn(
						"text-background transition-opacity duration-150",
						ready || refreshing ? "opacity-0" : "opacity-100",
					)}
				/>
				<path
					d="M14 20.5c1 2.4 7 2.4 8 0"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeLinecap="round"
					className={cn("text-background transition-opacity duration-150", ready ? "opacity-100" : "opacity-0")}
				/>
				<circle
					cx="18"
					cy="21"
					r="1.6"
					className={cn(
						"fill-background transition-opacity duration-150",
						refreshing ? "opacity-100" : "opacity-0",
					)}
				/>
			</motion.svg>
		</motion.span>
	);
}

function usePullGesture({
	onRefresh,
	refreshing = false,
	disabled = false,
	threshold = 76,
	maxPull = 132,
	holdDistance = 68,
}: PullToRefreshProps) {
	const rootRef = useRef<HTMLElement>(null);
	const onRefreshRef = useRef(onRefresh);
	const suppressClick = useRef(false);
	const [failed, setFailed] = useState(false);
	const gestureRef = useRef<Gesture>({ ...EMPTY_GESTURE });
	const animationRef = useRef<{ stop: () => void } | null>(null);
	const statusRef = useRef<PullToRefreshStatus>("idle");
	const disabledRef = useRef(disabled);
	const externalRefreshingRef = useRef(refreshing);
	const refreshingRef = useRef(refreshing);
	const [status, setStatusState] = useState<PullToRefreshStatus>("idle");
	const [internalRefreshing, setInternalRefreshing] = useState(false);
	const reduce = useReducedMotion();
	const pullThreshold = Math.max(24, threshold);
	const pullLimit = Math.max(maxPull, pullThreshold + 24);
	const restingDistance = Math.min(Math.max(0, holdDistance), pullThreshold);
	const y = useMotionValue(0);
	const progress = useTransform(y, [0, pullThreshold], [0, 1]);
	const indicatorOpacity = useTransform(y, [0, 10, pullThreshold], [0, 0.45, 1]);
	const indicatorScale = useTransform(y, [0, pullThreshold], [0.86, 1]);
	const isRefreshing = refreshing || internalRefreshing;

	useLayoutEffect(() => {
		onRefreshRef.current = onRefresh;
		disabledRef.current = disabled;
		externalRefreshingRef.current = refreshing;
		refreshingRef.current = isRefreshing;
	}, [onRefresh, disabled, refreshing, isRefreshing]);

	const setStatus = useCallback((next: PullToRefreshStatus) => {
		if (statusRef.current === next) return;
		statusRef.current = next;
		setStatusState(next);
	}, []);

	const settle = useCallback(
		(target: number) => {
			animationRef.current?.stop();

			if (reduce) {
				y.set(target);

				return;
			}

			animationRef.current = animate(y, target, SPRING_PANEL);
		},
		[reduce, y],
	);

	const updatePull = useCallback(
		(distance: number) => {
			if (disabledRef.current || refreshingRef.current) return false;
			animationRef.current?.stop();

			const next = resistedDistance(distance, pullLimit);
			y.set(next);
			setStatus(next >= pullThreshold ? "ready" : "pulling");

			return next >= pullThreshold;
		},
		[pullLimit, pullThreshold, setStatus, y],
	);

	const runRefresh = useCallback(async () => {
		if (disabledRef.current || refreshingRef.current) return;

		refreshingRef.current = true;
		setFailed(false);
		setInternalRefreshing(true);
		setStatus("refreshing");
		settle(restingDistance);

		try {
			await onRefreshRef.current();
			rootRef.current?.scrollTo({ top: 0, behavior: "instant" });
		} catch {
			setFailed(true);
		} finally {
			refreshingRef.current = externalRefreshingRef.current;
			setInternalRefreshing(false);

			// A synchronous refresh can resolve before React commits the temporary
			// internal state, so release here instead of relying only on the effect.
			if (!externalRefreshingRef.current) {
				setStatus("idle");
				settle(0);
			}
		}
	}, [restingDistance, rootRef, setStatus, settle]);

	const cancelPull = useCallback(() => {
		gestureRef.current = { ...EMPTY_GESTURE };

		if (!refreshingRef.current) {
			setStatus("idle");
			settle(0);
		}
	}, [setStatus, settle]);

	const finishPull = useCallback(() => {
		const shouldRefresh =
			statusRef.current === "ready" && y.get() >= pullThreshold && !disabledRef.current && !refreshingRef.current;

		cancelPull();

		if (shouldRefresh) {
			void runRefresh();

			return;
		}

		setStatus("idle");
		settle(0);
	}, [cancelPull, pullThreshold, runRefresh, setStatus, settle, y]);

	useEffect(() => {
		if (isRefreshing) {
			setStatus("refreshing");
			settle(restingDistance);

			return;
		}

		if (statusRef.current === "refreshing") {
			setStatus("idle");
			settle(0);
		}
	}, [isRefreshing, restingDistance, setStatus, settle]);

	useTouchPull({ rootRef, gestureRef, suppressClick, disabledRef, refreshingRef, cancelPull, finishPull, updatePull });

	useWheelPull({ rootRef, disabledRef, refreshingRef, cancelPull, finishPull, updatePull });

	useEffect(() => {
		return () => animationRef.current?.stop();
	}, []);

	const blockDragClick = (event: ReactMouseEvent<HTMLElement>) => {
		if (suppressClick.current) {
			suppressClick.current = false;
			event.preventDefault();
			event.stopPropagation();
		}
	};

	return {
		rootRef,
		blockDragClick,
		failed,
		gestureRef,
		status,
		reduce,
		y,
		progress,
		indicatorOpacity,
		indicatorScale,
		isRefreshing,
		runRefresh,
		finishPull,
		cancelPull,
	};
}

function useTouchPull({
	rootRef,
	gestureRef,
	suppressClick,
	disabledRef,
	refreshingRef,
	cancelPull,
	finishPull,
	updatePull,
}: {
	rootRef: RefObject<HTMLElement | null>;
	gestureRef: RefObject<Gesture>;
	suppressClick: RefObject<boolean>;
	disabledRef: RefObject<boolean>;
	refreshingRef: RefObject<boolean>;
	cancelPull: () => void;
	finishPull: () => void;
	updatePull: (distance: number) => boolean;
}) {
	useEffect(() => {
		const root = rootRef.current;

		if (!root) return;

		const onTouchStart = (event: TouchEvent) => {
			if (event.touches.length !== 1 || root.scrollTop > 0 || disabledRef.current || refreshingRef.current) {
				return;
			}

			suppressClick.current = false;
			const touch = event.touches[0];
			gestureRef.current = {
				active: true,
				startX: touch.clientX,
				startY: touch.clientY,
			};
		};

		const onTouchMove = (event: TouchEvent) => {
			const gesture = gestureRef.current;
			const touch = event.touches[0];

			if (!gesture.active) return;

			if (!touch || event.touches.length !== 1) {
				cancelPull();

				return;
			}

			const deltaX = touch.clientX - gesture.startX;
			const deltaY = touch.clientY - gesture.startY;

			if (root.scrollTop > 0 || deltaY < 0 || Math.abs(deltaX) > Math.max(6, deltaY)) {
				cancelPull();

				return;
			}

			if (deltaY < 6) return;
			suppressClick.current = true;

			if (event.cancelable) event.preventDefault();
			updatePull(deltaY);
		};

		const onTouchEnd = () => {
			if (gestureRef.current.active) finishPull();
		};

		root.addEventListener("touchstart", onTouchStart, { passive: true });
		root.addEventListener("touchmove", onTouchMove, { passive: false });
		root.addEventListener("touchend", onTouchEnd);
		root.addEventListener("touchcancel", cancelPull);

		return () => {
			root.removeEventListener("touchstart", onTouchStart);
			root.removeEventListener("touchmove", onTouchMove);
			root.removeEventListener("touchend", onTouchEnd);
			root.removeEventListener("touchcancel", cancelPull);
		};
	}, [cancelPull, finishPull, rootRef, updatePull, gestureRef, suppressClick, disabledRef, refreshingRef]);
}

function useWheelPull({
	rootRef,
	disabledRef,
	refreshingRef,
	cancelPull,
	finishPull,
	updatePull,
}: {
	rootRef: RefObject<HTMLElement | null>;
	disabledRef: RefObject<boolean>;
	refreshingRef: RefObject<boolean>;
	cancelPull: () => void;
	finishPull: () => void;
	updatePull: (distance: number) => boolean;
}) {
	useEffect(() => {
		const root = rootRef.current;

		if (!root) return;
		const gesture = new WheelPull({ pull: updatePull, release: finishPull, cancel: cancelPull });

		const wheel = (event: WheelEvent) => {
			if (event.ctrlKey || root.scrollTop > 0 || disabledRef.current) {
				gesture.cancel();

				return;
			}

			if (gesture.released) {
				gesture.move(upwardWheelPixels(event, root), !refreshingRef.current);

				if (event.deltaY < 0) event.preventDefault();

				return;
			}

			if (refreshingRef.current || event.deltaY > 0) {
				gesture.cancel();

				return;
			}

			// Zero vertical movement at the end of a diagonal swipe is not a reversal.
			if (event.deltaY === 0 || (!gesture.active && Math.abs(event.deltaX) > Math.abs(event.deltaY))) return;
			event.preventDefault();
			gesture.move(upwardWheelPixels(event, root));
		};

		root.addEventListener("wheel", wheel, { passive: false });

		return () => {
			gesture.dispose();
			root.removeEventListener("wheel", wheel);
		};
	}, [rootRef, disabledRef, refreshingRef, cancelPull, finishPull, updatePull]);
}

function upwardWheelPixels(event: WheelEvent, root: HTMLElement) {
	const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientHeight : 1;

	return Math.max(0, -event.deltaY) * unit;
}

export function PullToRefresh(props: PullToRefreshProps) {
	const {
		children,
		scrollRef,
		scrolling,
		refreshLabel = "Refresh content",
		disabled = false,
		pullingLabel = "Pull to refresh",
		releaseLabel = "Release to refresh",
		refreshingLabel = "Refreshing",
		ariaLabel = "Refreshable content",
		className,
		contentClassName,
		indicatorClassName,
	} = props;

	const {
		rootRef,
		blockDragClick,
		failed,
		gestureRef,
		status,
		reduce,
		y,
		progress,
		indicatorOpacity,
		indicatorScale,
		isRefreshing,
		runRefresh,
	} = usePullGesture(props);

	const label = status === "refreshing" ? refreshingLabel : status === "ready" ? releaseLabel : pullingLabel;

	/* oxlint-disable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions -- The scroll region supports keyboard scrolling and suppresses native link dragging only during a pull gesture. */
	return (
		<section
			ref={(node) => {
				rootRef.current = node;

				if (scrollRef) scrollRef.current = node;
			}}
			tabIndex={0}
			data-scrolling={scrolling || undefined}
			onClickCapture={blockDragClick}
			aria-label={ariaLabel}
			aria-busy={isRefreshing}
			data-state={status}
			data-disabled={disabled || undefined}
			onDragStart={(event) => {
				if (gestureRef.current.active) event.preventDefault();
			}}
			className={cn(
				"relative w-full overflow-y-auto overscroll-contain bg-background [overflow-anchor:none]",
				// No `touch-none` here — this element is the scroller, and the pull
				// only takes over once the content is already at the top. The callout
				// has to be off from the first frame though: iOS decides on it while
				// the finger is still resting, long before the pull is recognised.
				// Whatever the consumer renders inside stays selectable with a mouse;
				// only the pull itself suppresses selection, and only while it runs,
				// so dragging the page down cannot highlight it on the way.
				TOUCH_GESTURE_CONTENT_CLASS,
				(status === "pulling" || status === "ready") && "select-none",
				(disabled || isRefreshing) && "cursor-default",
				className,
			)}
		>
			{!disabled && (
				<Button
					variant="secondary"
					size="sm"
					className="sr-only focus:not-sr-only"
					disabled={isRefreshing}
					onClick={() => void runRefresh()}
				>
					{refreshLabel}
				</Button>
			)}
			{failed && (
				<p role="alert" className="p-3 text-center text-sm text-destructive">
					Could not refresh. Pull again or use the refresh button to retry.
				</p>
			)}
			<PullIndicator
				{...{ status, reduce, progress, indicatorOpacity, indicatorScale, indicatorClassName, label }}
			/>

			<motion.div
				style={
					// SAFETY: CSS custom properties are not in React.CSSProperties; --content-y carries the same per-frame MotionValue, consumed by translate below.
					{ "--content-y": y } as CSSProperties
				}
				className={cn(
					"relative z-10 min-h-full translate-[0_calc(var(--content-y)*1px)] bg-inherit will-change-transform",
					contentClassName,
				)}
			>
				{children}
			</motion.div>
		</section>
	);
}

/* oxlint-enable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */

function PullIndicator({
	status,
	reduce,
	progress,
	indicatorOpacity,
	indicatorScale,
	indicatorClassName,
	label,
}: {
	status: PullToRefreshStatus;
	reduce: boolean | null;
	progress: MotionValue<number>;
	indicatorOpacity: MotionValue<number>;
	indicatorScale: MotionValue<number>;
	indicatorClassName?: string;
	label: ReactNode;
}) {
	return (
		<motion.div
			aria-live="polite"
			aria-atomic="true"
			style={
				// SAFETY: CSS custom properties are not in React.CSSProperties; --ind-opacity/scale carry the same per-frame MotionValues, consumed by opacity-(--ind-opacity) and scale-(--ind-scale) below.
				reduce
					? ({ "--ind-opacity": indicatorOpacity } as CSSProperties)
					: ({
							"--ind-opacity": indicatorOpacity,
							"--ind-scale": indicatorScale,
						} as CSSProperties)
			}
			className={cn(
				"pointer-events-none absolute inset-x-0 top-0 z-0 flex h-[4.25rem] flex-col items-center justify-center gap-0.5 bg-linear-to-b from-background via-background/95 to-transparent text-xs font-medium text-muted-foreground opacity-(--ind-opacity)",
				!reduce && "scale-(--ind-scale)",
				indicatorClassName,
			)}
		>
			<RefreshBuddy progress={progress} status={status} reduce={Boolean(reduce)} />
			<span className="relative h-4 min-w-24 text-center">
				<AnimatePresence initial={false} mode="wait">
					<motion.span
						key={status}
						initial={reduce ? { opacity: 0 } : { opacity: 0, y: 3 }}
						animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
						exit={reduce ? { opacity: 0 } : { opacity: 0, y: -3 }}
						transition={LABEL_SWAP}
						className="absolute inset-x-0 whitespace-nowrap"
					>
						{label}
					</motion.span>
				</AnimatePresence>
			</span>
		</motion.div>
	);
}
