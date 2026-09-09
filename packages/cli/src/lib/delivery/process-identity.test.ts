import { expect, test } from "bun:test";
import { processIdentity } from "./process-identity";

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
