import { expect, test } from "bun:test";
import { compareProcessStart, processIdentity, processOutcome } from "./process-identity";

test("kernel process identity is stable while alive and disappears after exit", async () => {
	const self = processIdentity(process.pid);
	expect(self).toBeTruthy();
	expect(processIdentity(process.pid)).toBe(self);
	const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
		stdout: "ignore",
		stderr: "ignore",
	});
	try {
		const identity = processIdentity(child.pid);
		expect(identity).toBeTruthy();
		expect(identity).not.toBe(self);
		expect(processIdentity(child.pid)).toBe(identity);
	} finally {
		child.kill();
		await child.exited;
	}
	expect(processIdentity(child.pid)).toBeNull();
});

test("numeric start ordering handles clock widths and Darwin microseconds", () => {
	expect(compareProcessStart("linux:boot:9", "linux:boot:10")).toBe(-1);
	expect(compareProcessStart("darwin:9:999999", "darwin:10:0")).toBe(-1);
	expect(compareProcessStart("darwin:10:9", "darwin:10:10")).toBe(-1);
	expect(compareProcessStart("9007199254740993", "9007199254740992")).toBe(1);
	expect(compareProcessStart("10", "10")).toBe(0);
});
test("process outcome distinguishes live identity, PID reuse and unverifiable holder", () => {
	const start = processIdentity(process.pid);
	if (!start) throw new Error("identity");
	expect(processOutcome(process.pid, start)).toBe("alive");
	expect(processOutcome(process.pid, "reused")).toBe("dead");
	expect(processOutcome(0, "unverifiable")).toBe("unknown");
});
