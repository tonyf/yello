#!/usr/bin/env bun
import { writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { HOOK_BUDGET_MS, OUTPUT_RESERVE_MS } from "./lib/delivery/constants";

// This branch covers module loading and parsing as well as the hook operation itself.
if (process.argv[2] === "hook" && process.argv[3] === "run") {
	const deadline = performance.now() - process.uptime() * 1000 + HOOK_BUDGET_MS;
	let emitted = false;
	const finish = (value: unknown) => {
		if (emitted) return;
		emitted = true;
		try {
			writeSync(1, `${JSON.stringify(value)}\n`);
		} catch {
			/* Closed stdout still exits successfully. */
		}
		process.exit(0);
	};
	const timer = setTimeout(() => finish({}), Math.max(0, deadline - OUTPUT_RESERVE_MS - performance.now()));
	try {
		const { values } = parseArgs({
			args: process.argv.slice(4),
			options: { harness: { type: "string" } },
			strict: true,
			allowPositionals: false,
		});
		const { harness } = values;
		if (!harness) throw new Error("Harness is required.");
		const { runHook } = await import("./lib/delivery/hook-runner");
		finish(await runHook(harness, deadline));
	} catch {
		finish({});
	} finally {
		clearTimeout(timer);
	}
} else {
	await import("./cli");
}
