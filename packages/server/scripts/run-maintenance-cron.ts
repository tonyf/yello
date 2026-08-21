export const maintenanceJobs = ["cron:external-sync"] as const;

type MaintenanceJob = (typeof maintenanceJobs)[number];
type MaintenanceChild = {
	exited: Promise<number>;
	kill(signal?: NodeJS.Signals): void;
};
type SpawnMaintenanceJob = (job: MaintenanceJob, signal: AbortSignal) => MaintenanceChild;

const TERMINATION_GRACE_MS = 1_000;

export async function runMaintenanceJobs(input: {
	jobs?: readonly MaintenanceJob[];
	signal: AbortSignal;
	spawnJob?: SpawnMaintenanceJob;
	onFailure?: (job: MaintenanceJob, exitCode: number) => void;
}) {
	const jobs = input.jobs ?? maintenanceJobs;
	const spawnJob = input.spawnJob ?? spawnMaintenanceJob;
	const onFailure =
		input.onFailure ??
		((job, exitCode) => {
			console.error("[maintenance-cron] job failed", { job, exitCode });
		});
	let failed = false;

	for (const job of jobs) {
		if (input.signal.aborted) break;
		let child: MaintenanceChild;
		try {
			child = spawnJob(job, input.signal);
		} catch (error) {
			if (input.signal.aborted) break;
			throw error;
		}
		let childExited = false;
		let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
		const forceKillAfterGrace = () => {
			if (forceKillTimer) return;
			forceKillTimer = setTimeout(() => {
				if (childExited) return;
				try {
					child.kill("SIGKILL");
				} catch {
					/* the child exited between the status check and signal */
				}
			}, TERMINATION_GRACE_MS);
			forceKillTimer.unref();
		};
		input.signal.addEventListener("abort", forceKillAfterGrace, { once: true });
		if (input.signal.aborted) forceKillAfterGrace();

		let exitCode: number;
		try {
			exitCode = await child.exited;
			childExited = true;
		} finally {
			input.signal.removeEventListener("abort", forceKillAfterGrace);
			if (forceKillTimer) clearTimeout(forceKillTimer);
		}

		if (input.signal.aborted) break;
		if (exitCode !== 0) {
			failed = true;
			onFailure(job, exitCode);
		}
	}

	return failed;
}

function spawnMaintenanceJob(job: MaintenanceJob, signal: AbortSignal) {
	return Bun.spawn([process.execPath, "run", job], {
		cwd: import.meta.dir.replace(/\/scripts$/, ""),
		env: process.env,
		stdin: "ignore",
		stdout: "inherit",
		stderr: "inherit",
		signal,
		killSignal: "SIGTERM",
	});
}

async function main() {
	const abortController = new AbortController();
	let receivedSignal: "SIGINT" | "SIGTERM" | null = null;
	const onSignal = (signal: "SIGINT" | "SIGTERM") => {
		receivedSignal ??= signal;
		abortController.abort();
	};
	const onSigint = () => onSignal("SIGINT");
	const onSigterm = () => onSignal("SIGTERM");
	process.once("SIGINT", onSigint);
	process.once("SIGTERM", onSigterm);

	try {
		const failed = await runMaintenanceJobs({ signal: abortController.signal });
		if (receivedSignal === "SIGINT") return 130;
		if (receivedSignal === "SIGTERM") return 143;
		return failed ? 1 : 0;
	} finally {
		process.off("SIGINT", onSigint);
		process.off("SIGTERM", onSigterm);
	}
}

if (import.meta.main) process.exitCode = await main();
