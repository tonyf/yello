import { expect, test } from "vitest";
import { inferenceWindows } from "./windows";

test.each([1, 4096, 4097, 6144, 6145, 128000])(
	"windowing covers all %i tokens exactly once with full attention context",
	(tokens) => {
		let cursor = 0;

		for (const window of inferenceWindows(tokens)) {
			expect(window.end - window.start).toBeLessThanOrEqual(4096);
			expect(window.start + window.keepStart).toBe(cursor);

			if (window.start > 0) expect(window.keepStart).toBe(1024);

			if (window.end < tokens) expect(window.end - window.start - window.keepEnd).toBe(1024);
			cursor = window.start + window.keepEnd;
		}

		expect(cursor).toBe(tokens);
	},
);
