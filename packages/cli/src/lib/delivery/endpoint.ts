import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { DeliveryFailure } from "./errors";
import type { Endpoint } from "./types";

export function canonicalSocketPath(path: string): string {
	const resolving = new Set<string>();
	function entry(candidate: string): string {
		let stat: ReturnType<typeof lstatSync>;
		try {
			stat = lstatSync(candidate);
		} catch (error) {
			// Missing descendants still have a canonical spelling through their existing parents.
			if (error instanceof Error && "code" in error && error.code === "ENOENT") return candidate;
			throw error;
		}
		// Only directories are passed to realpath. Socket inodes are never passed to it.
		if (stat.isDirectory()) return realpathSync(candidate);
		if (!stat.isSymbolicLink()) return candidate;
		if (resolving.has(candidate))
			throw new DeliveryFailure("Socket path contains a symlink cycle.", "native_config_invalid", "stop");
		resolving.add(candidate);
		try {
			return walk(readlinkSync(candidate), dirname(candidate));
		} finally {
			resolving.delete(candidate);
		}
	}
	function walk(value: string, base: string): string {
		let current = isAbsolute(value) ? "/" : base;
		for (const component of value.split("/")) {
			if (!component || component === ".") continue;
			// Resolve '..' after symlinks, as the kernel does, rather than collapsing it lexically first.
			current = component === ".." ? dirname(current) : entry(join(current, component));
		}
		return current;
	}
	return walk(path, realpathSync(process.cwd()));
}

export function endpointKey(endpoint: Endpoint): string {
	return endpoint.harness === "codex"
		? `codex|${endpoint.socketPath === null ? "-" : canonicalSocketPath(endpoint.socketPath)}|${endpoint.threadId}`
		: `claude|${endpoint.sessionId}`;
}
