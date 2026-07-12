const jobs = ["cron:webhooks", "cron:external-sync"] as const;
let failed = false;

for (const job of jobs) {
	const child = Bun.spawn([process.execPath, "run", job], {
		cwd: import.meta.dir.replace(/\/scripts$/, ""),
		env: process.env,
		stdout: "inherit",
		stderr: "inherit",
	});
	const exitCode = await child.exited;
	if (exitCode !== 0) {
		failed = true;
		console.error("[maintenance-cron] job failed", { job, exitCode });
	}
}

if (failed) process.exitCode = 1;
