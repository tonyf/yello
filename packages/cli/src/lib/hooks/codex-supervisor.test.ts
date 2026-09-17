import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { codexRecoveryDelay } from "./codex-supervisor";

afterEach(() => {
	mock.restore();
});

test.each([0, 1])("recovery lasts five minutes at jitter fraction %s", (fraction) => {
	spyOn(Math, "random").mockReturnValue(fraction);
	let elapsed = 0;
	let attempt = 1;
	let delay: number | undefined;

	while ((delay = codexRecoveryDelay(attempt, elapsed)) !== undefined) {
		expect(delay).toBeGreaterThan(0);
		expect(delay).toBeLessThanOrEqual(30_000);
		elapsed += delay;
		attempt++;
	}

	expect(attempt).toBeGreaterThan(6);
	expect(elapsed).toBe(300_000);
});

test("host probe time counts toward the deadline and the final wait does not overshoot it", () => {
	spyOn(Math, "random").mockReturnValue(1);
	expect(codexRecoveryDelay(1, 0)).toBe(1000);
	expect(codexRecoveryDelay(2, 299_750)).toBe(250);
	expect(codexRecoveryDelay(3, 300_000)).toBeUndefined();
	expect(codexRecoveryDelay(3, 305_000)).toBeUndefined();
});
