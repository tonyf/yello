import { dlopen, FFIType, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";
import { DeliveryFailure } from "./errors";

// Kernel start times distinguish an original worker from an unrelated reused PID.
// Darwin ABI: sys/proc_info.h, PROC_PIDTBSDINFO (3), struct proc_bsdinfo (136 bytes).
const darwin =
	process.platform === "darwin"
		? dlopen("/usr/lib/libproc.dylib", {
				proc_pidinfo: {
					args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
					returns: FFIType.i32,
				},
			})
		: undefined;
const windows =
	process.platform === "win32"
		? dlopen("kernel32.dll", {
				OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
				GetProcessTimes: {
					args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
					returns: FFIType.i32,
				},
				CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
			})
		: undefined;

function windowsIdentity(pid: number): string | undefined {
	if (!windows) return;
	// PROCESS_QUERY_LIMITED_INFORMATION; each FILETIME contains two 32-bit words.
	const handle = windows.symbols.OpenProcess(0x1000, 0, pid);
	if (!handle) return;
	try {
		const times = Buffer.alloc(32);
		if (windows.symbols.GetProcessTimes(handle, ptr(times), ptr(times, 8), ptr(times, 16), ptr(times, 24)))
			return `win32:${times.readBigUInt64LE(0)}`;
	} finally {
		windows.symbols.CloseHandle(handle);
	}
}

let bootId: string | undefined;

function exited(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "ESRCH";
	}
	return false;
}

export function processIdentity(pid: number): string | null {
	if (exited(pid)) return null;
	try {
		if (windows) {
			const identity = windowsIdentity(pid);
			if (identity) return identity;
		} else if (darwin) {
			const info = Buffer.alloc(136);
			if (darwin.symbols.proc_pidinfo(pid, 3, 0, ptr(info), info.length) === info.length)
				return `darwin:${info.readBigUInt64LE(120)}:${info.readBigUInt64LE(128)}`;
		} else if (process.platform === "linux") {
			bootId ??= readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			// comm is parenthesized and can contain spaces or closing parentheses.
			const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
			const started = fields[19]; // Field 22: starttime in ticks since boot.
			if (started && /^\d+$/.test(started)) return `linux:${bootId}:${started}`;
		}
	} catch {
		/* Recheck process exit before treating missing metadata as an error. */
	}
	if (exited(pid)) return null;
	throw new DeliveryFailure(
		"Cannot verify delivery worker process identity on this host.",
		"harness_pid_unavailable",
		"stop",
	);
}

/** An unverifiable holder retains its lock. Only positive evidence of death permits reclaim. */
export function processOutcome(pid: number, processStart: string): "alive" | "dead" | "unknown" {
	try {
		const current = processIdentity(pid);
		return current === processStart ? "alive" : "dead";
	} catch {
		return "unknown";
	}
}

/** Kernel clocks are integers, not lexicographically sortable identity strings. */
export function compareProcessStart(left: string, right: string): number {
	const numeric = (start: string) => {
		const parts = start.split(":");
		if (parts[0] === "darwin") return BigInt(parts[1] ?? "") * 1_000_000n + BigInt(parts[2] ?? "");
		return BigInt(parts.at(-1) ?? "");
	};
	const a = numeric(left);
	const b = numeric(right);
	return a < b ? -1 : a > b ? 1 : 0;
}
