import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";

/** Watch directories because state/registration writers replace files atomically. */
export function monitorFileChanges(paths: string[], changed: () => void, repairMs = 30000) {
	const directories = new Map<string, Set<string>>();
	const watchers = new Set<FSWatcher>();
	let pending: ReturnType<typeof setTimeout> | undefined;
	let closed = false;

	for (const path of paths) {
		const directory = dirname(path);
		const names = directories.get(directory) ?? new Set<string>();
		names.add(basename(path));
		directories.set(directory, names);
	}

	const notify = () => {
		if (closed || pending !== undefined) return;
		pending = setTimeout(() => {
			pending = undefined;

			if (!closed) changed();
		}, 0);
	};

	const attach = () => {
		for (const watcher of watchers) watcher.close();
		watchers.clear();

		for (const [directory, names] of directories) {
			try {
				const watcher = watch(directory, (_event, filename) => {
					if (filename === null || names.has(filename)) notify();
				});

				watchers.add(watcher);
				watcher.on("error", () => {
					watcher.close();
					watchers.delete(watcher);
					notify();
				});
			} catch {
				// Missing directories and unsupported watchers recover on the slow repair pass.
			}
		}
	};

	attach();

	const repair = setInterval(() => {
		// Reattach even after a directory itself was atomically replaced.
		attach();
		notify();
	}, repairMs);

	return () => {
		closed = true;
		clearInterval(repair);
		clearTimeout(pending);

		for (const watcher of watchers) watcher.close();
		watchers.clear();
	};
}
