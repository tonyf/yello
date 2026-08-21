import { describe, expect, test, vi } from "vitest";
import { maintenanceJobs, runMaintenanceJobs } from "./run-maintenance-cron";

describe("maintenance subprocess lifecycle", () => {
	test("runs jobs sequentially and reports every nonzero exit", async () => {
		const abortController = new AbortController();
		const spawned: string[] = [];
		const failures: Array<{ job: string; exitCode: number }> = [];
		const jobs = [maintenanceJobs[0], maintenanceJobs[0]] as const;
		const exitCodes = [2, 0];
		let spawnCount = 0;

		const failed = await runMaintenanceJobs({
			jobs,
			signal: abortController.signal,
			spawnJob: (job) => {
				spawned.push(job);
				return { exited: Promise.resolve(exitCodes[spawnCount++] ?? 0), kill: vi.fn() };
			},
			onFailure: (job, exitCode) => failures.push({ job, exitCode }),
		});

		expect(failed).toBe(true);
		expect(spawned).toEqual([...jobs]);
		expect(failures).toEqual([{ job: maintenanceJobs[0], exitCode: 2 }]);
	});

	test("aborts the active job, awaits it, and skips remaining jobs", async () => {
		const abortController = new AbortController();
		const spawned: string[] = [];
		let resolveExit: ((exitCode: number) => void) | undefined;
		const activeExited = new Promise<number>((resolve) => {
			resolveExit = resolve;
		});

		const run = runMaintenanceJobs({
			jobs: [maintenanceJobs[0], maintenanceJobs[0]],
			signal: abortController.signal,
			spawnJob: (job, signal) => {
				spawned.push(job);
				signal.addEventListener("abort", () => resolveExit?.(143), { once: true });
				return { exited: activeExited, kill: vi.fn() };
			},
			onFailure: vi.fn(),
		});
		await Promise.resolve();
		abortController.abort();

		await expect(run).resolves.toBe(false);
		expect(spawned).toEqual([maintenanceJobs[0]]);
	});

	test("does not spawn when the signal is already aborted", async () => {
		const abortController = new AbortController();
		abortController.abort();
		const spawnJob = vi.fn();

		await expect(runMaintenanceJobs({ signal: abortController.signal, spawnJob })).resolves.toBe(false);
		expect(spawnJob).not.toHaveBeenCalled();
	});

	test("treats an abort racing with spawn as shutdown", async () => {
		const abortController = new AbortController();
		const spawnJob = vi.fn(() => {
			abortController.abort();
			throw new DOMException("cancelled", "AbortError");
		});

		await expect(runMaintenanceJobs({ signal: abortController.signal, spawnJob })).resolves.toBe(false);
		expect(spawnJob).toHaveBeenCalledOnce();
	});
});
