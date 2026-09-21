import { existsSync, realpathSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { defaultConfigDirectory } from "@/lib/paths";
import { acquireProcessLease } from "@/lib/process-lease";
import { CLI_DISTRIBUTION } from "@/lib/version";
import { createNotificationBackend } from "./backend";

const Settings = z.object({ version: z.literal(1), enabled: z.boolean() });

const text = (maximum: number) =>
	z
		.string()
		.min(1)
		.max(maximum)
		// OS text must not contain NUL or terminal control characters; newlines and tabs remain valid.
		// oxlint-disable-next-line no-control-regex
		.refine((value) => value.trim().length > 0 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value));

const Notification = z.object({
	id: z
		.string()
		.min(1)
		.max(128)
		.regex(/^[a-zA-Z0-9_.:-]+$/)
		.optional(),
	title: text(200),
	message: text(4000),
	sound: z.boolean().optional(),
});

type Notification = z.infer<typeof Notification>;

type Backend = ReturnType<typeof createNotificationBackend>;

export function notificationLocations() {
	const directory = join(defaultConfigDirectory(), "notifications");

	const destination =
		process.platform === "darwin"
			? join(homedir(), "Applications", "Yello Notifications.app")
			: join(directory, "helper");

	const bundledDirectory =
		CLI_DISTRIBUTION === "source"
			? resolve(
					import.meta.dir,
					"../../../dist/notifications",
					`${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`,
				)
			: CLI_DISTRIBUTION === "standalone"
				? join(dirname(realpathSync(process.execPath)), "notifications")
				: undefined;

	return { directory, destination, bundledDirectory, platform: process.platform };
}

type Locations = ReturnType<typeof notificationLocations>;

function helperPath(locations: Locations) {
	return locations.platform === "darwin"
		? join(locations.destination, "Contents/MacOS/terminal-notifier")
		: join(locations.destination, "snoretoast.exe");
}

/** One user-owned identity and operation lease across every harness and config store. */
export class NotificationService {
	private readonly backend: Backend;

	constructor(
		private readonly locations = notificationLocations(),
		backend?: Backend,
	) {
		this.backend =
			backend ?? createNotificationBackend({ platform: locations.platform, helperPath: helperPath(locations) });
	}

	private async settings() {
		let value: string;

		try {
			value = await readFile(join(this.locations.directory, "settings.json"), "utf8");
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") return { enabled: false };
			throw error;
		}

		try {
			return Settings.parse(JSON.parse(value));
		} catch {
			throw new CliError(
				"Notification settings are invalid. Run yello notifications setup again.",
				"notifications_invalid_settings",
			);
		}
	}

	private async save(enabled: boolean) {
		const path = join(this.locations.directory, "settings.json");
		const temporary = `${path}.${crypto.randomUUID()}.tmp`;

		try {
			await writeFile(temporary, `${JSON.stringify({ version: 1, enabled })}\n`, { mode: 0o600 });
			await rename(temporary, path);
		} finally {
			await rm(temporary, { force: true });
		}
	}

	async status() {
		const settings = await this.settings();
		const backend = await this.backend.probe();

		return {
			enabled: settings.enabled,
			ready: settings.enabled && backend.available && !["denied", "not-determined"].includes(backend.authorization),
			backend: this.backend.kind,
			...backend,
		};
	}

	async setup() {
		return this.exclusive(async () => {
			await this.installHelper();
			const status = await this.backend.setup();

			if (!status.available || ["denied", "not-determined"].includes(status.authorization))
				throw new CliError(
					"Notifications are not ready. Check OS notification permissions, then run setup again.",
					"notifications_not_ready",
					undefined,
					status,
				);
			await this.save(true);

			return this.status();
		});
	}

	async disable() {
		return this.exclusive(async () => {
			await this.save(false);

			return { enabled: false };
		});
	}

	async send(input: Notification) {
		const validated = Notification.safeParse(input);

		if (!validated.success)
			throw new CliError(
				"Provide a nonempty title (up to 200 characters), message (up to 4000), and an optional ID containing letters, numbers, '.', '_', ':', or '-'.",
				"invalid_arguments",
			);
		const notification = { ...validated.data, id: validated.data.id ?? crypto.randomUUID() };

		return this.exclusive(async () => {
			const status = await this.status();

			if (!status.enabled)
				throw new CliError("Notifications are disabled. Run yello notifications setup.", "notifications_disabled");

			if (!status.ready)
				throw new CliError(
					"Notifications are unavailable. Run yello notifications status for details.",
					"notifications_not_ready",
					undefined,
					status,
				);
			const result = await this.backend.send(notification);

			if (result.status !== "submitted")
				throw new CliError(
					result.status === "uncertain"
						? "The notification outcome is unknown. It may have been submitted; do not automatically retry."
						: "The OS did not accept the notification. Check yello notifications status and OS settings.",
					result.status === "uncertain" ? "notification_outcome_unknown" : "notification_failed",
					undefined,
					{ reason: result.reason },
				);

			return { id: notification.id, status: result.status, backend: this.backend.kind };
		});
	}

	private async exclusive<T>(operation: () => Promise<T>) {
		const deadline = Date.now() + 30_000;

		const busy = new CliError(
			"Another notification operation is still running. Try again once it finishes.",
			"notifications_busy",
		);

		let release: (() => void) | undefined;

		while (!release) {
			try {
				release = acquireProcessLease(join(this.locations.directory, "operation.lock"), busy);
			} catch (error) {
				if (error !== busy || Date.now() >= deadline) throw error;
				await Bun.sleep(50);
			}
		}

		try {
			return await operation();
		} finally {
			release();
		}
	}

	private async installHelper() {
		if (this.locations.platform !== "darwin" && this.locations.platform !== "win32") return;
		const bundle = this.locations.bundledDirectory;
		const source = bundle && (this.locations.platform === "darwin" ? join(bundle, "Yello.app") : bundle);

		if (!source || !existsSync(source))
			throw new CliError(
				"This installation has no bundled notification helper. Reinstall the standalone Yello CLI, or build notifications when running from source.",
				"notifications_helper_missing",
			);
		const destination = this.locations.destination;

		if (this.locations.platform === "darwin" && existsSync(destination)) {
			const plist = await readFile(join(destination, "Contents/Info.plist"), "utf8");

			if (!/<key>CFBundleIdentifier<\/key>\s*<string>sh\.yello\.notifications<\/string>/.test(plist))
				throw new CliError(
					"The notification app destination is occupied by another application.",
					"notifications_destination_conflict",
				);
		}

		await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
		const stage = `${destination}.${crypto.randomUUID()}.staging`;
		const backup = `${destination}.${crypto.randomUUID()}.previous`;
		let backedUp = false;

		try {
			await cp(source, stage, { recursive: true });

			if (existsSync(destination)) {
				await rename(destination, backup);
				backedUp = true;
			}

			try {
				await rename(stage, destination);
			} catch (error) {
				if (backedUp) await rename(backup, destination);
				throw error;
			}

			if (backedUp) await rm(backup, { recursive: true, force: true });
		} finally {
			await rm(stage, { recursive: true, force: true });
		}
	}
}
