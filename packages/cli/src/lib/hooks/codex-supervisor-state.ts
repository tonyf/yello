import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { readProcessLeaseOwner } from "@/lib/process-lease";

const SupervisorState = z.object({
	version: z.literal(1),
	pid: z.number().int().positive(),
	contextKey: z.string().startsWith("codex:"),
	serverUrl: z.string(),
	nativeSocket: z.string().optional(),
	desktopSocket: z.string().optional(),
	state: z.enum(["connecting", "running", "retrying", "needs_action"]),
	workerPid: z.number().int().positive().optional(),
	attempt: z.number().int().nonnegative(),
	code: z.string().optional(),
	retryAt: z.number().optional(),
});

export type SupervisorState = z.infer<typeof SupervisorState>;

export function supervisorPath(registration: string) {
	return `${registration}.supervisor.json`;
}

export function supervisorIsLive(state: SupervisorState) {
	try {
		process.kill(state.pid, 0);

		return true;
	} catch {
		return false;
	}
}

export function supervisorLeaseOwner(registration: string, state: SupervisorState) {
	const owner = readProcessLeaseOwner(`${supervisorPath(registration)}.lock`);

	return owner?.pid === state.pid && supervisorIsLive(state) ? owner.token : undefined;
}

/** Health data never supplies credentials or selects a different native endpoint. */
export function readSupervisor(registration: string): SupervisorState | undefined {
	const path = supervisorPath(registration);

	if (!existsSync(path)) return undefined;

	try {
		const stat = lstatSync(path);

		if (
			!stat.isFile() ||
			stat.isSymbolicLink() ||
			(stat.mode & 0o077) !== 0 ||
			stat.size > 8192 ||
			(process.getuid && stat.uid !== process.getuid())
		)
			return undefined;
		const parsed = SupervisorState.safeParse(JSON.parse(readFileSync(path, "utf8")));

		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

export function writeSupervisor(registration: string, state: SupervisorState) {
	const path = supervisorPath(registration);
	const temporary = `${path}.${crypto.randomUUID()}.tmp`;

	try {
		writeFileSync(temporary, JSON.stringify(state), { mode: 0o600, flag: "wx" });
		renameSync(temporary, path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
}

export function removeSupervisor(registration: string) {
	if (readSupervisor(registration)?.pid === process.pid) unlinkSync(supervisorPath(registration));
}
