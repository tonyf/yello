import { renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, test } from "vitest";
import { useLiveMessageEntrance } from "@/components/chats/chat-entrance";
import type { ChatStreamStatus } from "@/lib/chat-stream";

type Props = { status: ChatStreamStatus; latestSeqNum: number | null };

function renderEntrance(initialProps: Props) {
	return renderHook(({ status, latestSeqNum }: Props) => useLiveMessageEntrance(status, latestSeqNum), {
		initialProps,
	});
}

describe("useLiveMessageEntrance", () => {
	test("nothing animates while backfilling", () => {
		const { result, rerender } = renderEntrance({ status: "backfilling", latestSeqNum: null });
		expect(result.current(0)).toBeUndefined();

		rerender({ status: "backfilling", latestSeqNum: 41 });
		expect(result.current(41)).toBeUndefined();
		expect(result.current(42)).toBeUndefined();
	});

	test("latches on the first live render: later rows animate, earlier rows never do", () => {
		const { result, rerender } = renderEntrance({ status: "backfilling", latestSeqNum: 5 });
		rerender({ status: "live", latestSeqNum: 5 });

		expect(result.current(5)).toBeUndefined();
		expect(result.current(3)).toBeUndefined();
		expect(result.current(6)).toEqual(expect.stringContaining("animate-in"));
	});

	test("rerenders with a growing latestSeqNum do not move the threshold", () => {
		const { result, rerender } = renderEntrance({ status: "backfilling", latestSeqNum: 5 });
		rerender({ status: "live", latestSeqNum: 5 });
		rerender({ status: "live", latestSeqNum: 12 });

		expect(result.current(5)).toBeUndefined();
		expect(result.current(6)).toEqual(expect.stringContaining("animate-in"));
		expect(result.current(12)).toEqual(expect.stringContaining("animate-in"));
	});

	test("an empty stream going live animates the first message", () => {
		const { result, rerender } = renderEntrance({ status: "live", latestSeqNum: null });
		expect(result.current(0)).toEqual(expect.stringContaining("animate-in"));

		rerender({ status: "live", latestSeqNum: 0 });
		expect(result.current(0)).toEqual(expect.stringContaining("animate-in"));
	});

	test("a terminal error latches too, keeping every known row unanimated", () => {
		const { result, rerender } = renderEntrance({ status: "backfilling", latestSeqNum: 7 });
		rerender({ status: "error", latestSeqNum: 7 });

		expect(result.current(7)).toBeUndefined();
		expect(result.current(2)).toBeUndefined();
	});

	test("the threshold survives a reconnect: post-reconnect rows animate", () => {
		const { result, rerender } = renderEntrance({ status: "backfilling", latestSeqNum: 5 });
		rerender({ status: "live", latestSeqNum: 5 });
		rerender({ status: "reconnecting", latestSeqNum: 8 });
		rerender({ status: "live", latestSeqNum: 9 });

		expect(result.current(5)).toBeUndefined();
		expect(result.current(9)).toEqual(expect.stringContaining("animate-in"));
	});

	test("the resolver is referentially stable once latched", () => {
		const { result, rerender } = renderEntrance({ status: "backfilling", latestSeqNum: 5 });
		const beforeLatch = result.current;
		rerender({ status: "backfilling", latestSeqNum: 6 });
		expect(result.current).toBe(beforeLatch);

		rerender({ status: "live", latestSeqNum: 6 });
		const latched = result.current;
		rerender({ status: "live", latestSeqNum: 20 });
		expect(result.current).toBe(latched);
	});

	test("latches correctly under StrictMode double rendering", () => {
		const { result, rerender } = renderHook(
			({ status, latestSeqNum }: Props) => useLiveMessageEntrance(status, latestSeqNum),
			{ initialProps: { status: "backfilling", latestSeqNum: 5 } as Props, wrapper: StrictMode },
		);

		expect(result.current(6)).toBeUndefined();

		rerender({ status: "live", latestSeqNum: 5 });
		expect(result.current(5)).toBeUndefined();
		expect(result.current(6)).toEqual(expect.stringContaining("animate-in"));

		rerender({ status: "live", latestSeqNum: 12 });
		expect(result.current(5)).toBeUndefined();
		expect(result.current(6)).toEqual(expect.stringContaining("animate-in"));
	});
});
