import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { win32 } from "node:path";

export const NOTIFICATION_APP_ID = "sh.yello.notifications";

const COMMAND_TIMEOUT_MS = 15_000;

const AUTHORIZATION_TIMEOUT_MS = 120_000;

const OUTPUT_LIMIT = 32_768;

export type NotificationAuthorization = "authorized" | "denied" | "not-determined" | "unknown";

export interface BackendStatus {
	/** Helper and desktop identity are present. This does not establish OS permission or visibility. */
	available: boolean;
	authorization: NotificationAuthorization;
	reason?: string;
	detail?: string;
}

export interface NativeNotification {
	id: string;
	title: string;
	message: string;
	sound?: boolean;
}

export interface SubmissionResult {
	/** Submission is not proof of display: Focus, desktop settings, and dismissal still apply. */
	status: "submitted" | "failed" | "uncertain";
	reason?: string;
	detail?: string;
}

export interface NotificationCommand {
	executable: string;
	args: string[];
	timeoutMs: number;
	env: NodeJS.ProcessEnv;
}

export interface NotificationCommandResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut?: boolean;
	error?: string;
}

export type NotificationRunner = (command: NotificationCommand) => Promise<NotificationCommandResult>;

export interface NotificationBackend {
	kind: "macos" | "windows" | "linux" | "unsupported";
	probe(): Promise<BackendStatus>;
	setup(): Promise<BackendStatus>;
	send(notification: NativeNotification): Promise<SubmissionResult>;
}

export interface NotificationBackendOptions {
	platform?: NodeJS.Platform;
	/** Stable installed executable, including the enclosing signed app on macOS. */
	helperPath?: string;
	env?: NodeJS.ProcessEnv;
	run?: NotificationRunner;
	exists?: (path: string) => boolean;
	which?: (command: string) => string | null;
}

/** Never invokes a shell. A timed-out helper may already have posted; callers must not retry it. */
export const runNotificationCommand: NotificationRunner = async ({ executable, args, timeoutMs, env }) => {
	return new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let finished = false;
		let timedOut = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const finish = (result: Omit<NotificationCommandResult, "stdout" | "stderr">) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			resolve({ ...result, stdout, stderr });
		};

		try {
			const child = spawn(executable, args, {
				env,
				shell: false,
				windowsHide: true,
				stdio: ["ignore", "pipe", "pipe"],
			});

			child.stdout.on("data", (chunk: Buffer) => {
				stdout = (stdout + chunk.toString()).slice(0, OUTPUT_LIMIT);
			});
			child.stderr.on("data", (chunk: Buffer) => {
				stderr = (stderr + chunk.toString()).slice(0, OUTPUT_LIMIT);
			});
			child.on("error", (error) => {
				if (!timedOut) finish({ exitCode: null, error: error.message });
			});
			child.on("close", (exitCode) => finish({ exitCode, timedOut }));
			child.on("exit", (exitCode) => {
				if (timedOut) finish({ exitCode, timedOut });
			});
			timer = setTimeout(() => {
				timedOut = true;
				// Resolve only after the killed process exits, so the shared lease covers its lifetime.
				// The fallback bounds cleanup if the OS cannot reap it; the outcome stays uncertain.
				timer = setTimeout(() => {
					child.unref();
					finish({
						exitCode: null,
						timedOut: true,
						error: "The notification helper did not exit after termination.",
					});
				}, 1000);
				child.kill("SIGKILL");
				// Inherited descriptors must not extend the process-exit wait.
				child.stdout.destroy();
				child.stderr.destroy();
			}, timeoutMs);
		} catch (error) {
			finish({ exitCode: null, error: error instanceof Error ? error.message : String(error) });
		}
	});
};

function unavailable(reason: string, detail: string): BackendStatus {
	return { available: false, authorization: "unknown", reason, detail };
}

function setupFailure(result: SubmissionResult): BackendStatus {
	return {
		available: false,
		authorization: result.reason === "permission-denied" ? "denied" : "unknown",
		reason: result.reason ?? "setup-failed",
		detail: result.detail,
	};
}

function commandDetail(result: NotificationCommandResult) {
	return (
		result.error ||
		result.stderr.trim() ||
		result.stdout.trim() ||
		`Notification helper exited with code ${result.exitCode}.`
	);
}

function submission(result: NotificationCommandResult, kind: NotificationBackend["kind"]): SubmissionResult {
	if (result.timedOut || (kind === "macos" && result.exitCode === 4)) {
		return {
			status: "uncertain",
			reason: "helper-timeout",
			detail:
				"The helper exceeded its time budget. A notification may already have been submitted; do not retry automatically.",
		};
	}

	if (result.error) return { status: "failed", reason: "helper-unavailable", detail: commandDetail(result) };

	// SnoreToast attempts Show even when Windows reports notifications disabled, and can exit 0.
	if (
		kind === "windows" &&
		/Notifications are disabled|DisabledForApplication|DisabledForUser|DisabledByGroupPolicy|DisabledByManifest/i.test(
			`${result.stdout}\n${result.stderr}`,
		)
	) {
		return { status: "failed", reason: "permission-denied", detail: commandDetail(result) };
	}

	if (kind === "macos" && result.exitCode === 3) {
		return { status: "failed", reason: "permission-denied", detail: commandDetail(result) };
	}

	// Yello's SnoreToast build uses -nowait: only successful OS submission is exit 0.
	// Dismissal codes must not mask an incompatible helper or invalid arguments.
	if (result.exitCode === 0) {
		return { status: "submitted" };
	}

	if (result.exitCode === null)
		return { status: "uncertain", reason: "helper-interrupted", detail: commandDetail(result) };

	return { status: "failed", reason: "submission-failed", detail: commandDetail(result) };
}

function validNotification(notification: NativeNotification) {
	return [notification.id, notification.title, notification.message].every(
		(value) => value.trim().length > 0 && !value.includes("\0"),
	);
}

/** terminal-notifier strips one leading backslash after NSUserDefaults parses argv. */
function macValue(value: string) {
	return `\\${value}`;
}

function escapeMarkup(value: string) {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function backendKind(platform: NodeJS.Platform): NotificationBackend["kind"] {
	if (platform === "darwin") return "macos";

	if (platform === "win32") return "windows";

	if (platform === "linux") return "linux";

	return "unsupported";
}

function windowsShortcut(appData: string | undefined) {
	if (!appData || !win32.isAbsolute(appData)) return undefined;

	return win32.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Yello.lnk");
}

function macStatus(result: NotificationCommandResult): BackendStatus {
	if (result.timedOut || result.error || (result.exitCode !== 0 && result.exitCode !== 3))
		return unavailable("probe-failed", commandDetail(result));
	const identity = /^\s*bundle id\s+([^\r\n]+)$/m.exec(result.stdout)?.[1]?.trim();

	if (identity !== NOTIFICATION_APP_ID)
		return unavailable(
			"identity-mismatch",
			"The macOS notification helper is not registered with Yello's bundle identity. Run yello notifications setup.",
		);
	const permission = /^\s*authorization\s+([^\r\n]+)$/m.exec(result.stdout)?.[1]?.trim();
	const detail = result.stdout.trim();

	if (permission === "authorized" || permission === "provisional")
		return { available: true, authorization: "authorized", detail };

	if (permission === "denied")
		return { available: true, authorization: "denied", reason: "permission-denied", detail };

	if (permission === "not requested yet")
		return { available: true, authorization: "not-determined", reason: "permission-required", detail };

	return unavailable("probe-failed", "The macOS helper returned an unrecognized notification authorization status.");
}

export function createNotificationBackend(options: NotificationBackendOptions = {}): NotificationBackend {
	const platform = options.platform ?? process.platform;
	const kind = backendKind(platform);
	const env = options.env ?? process.env;
	const exists = options.exists ?? existsSync;
	const run = options.run ?? runNotificationCommand;
	const helperPath = kind === "linux" ? (options.which ?? Bun.which)("notify-send") : options.helperPath;
	const shortcutPath = windowsShortcut(env.APPDATA);

	const command = (args: string[], timeoutMs = COMMAND_TIMEOUT_MS) => {
		if (!helperPath) throw new Error("Notification helper must be installed before invocation.");

		return run({ executable: helperPath, args, timeoutMs, env });
	};

	const installationStatus = (): BackendStatus => {
		if (kind === "unsupported")
			return unavailable("unsupported-platform", `Native notifications are not supported on ${platform}.`);

		if (!helperPath || !exists(helperPath))
			return unavailable(
				"helper-missing",
				kind === "linux"
					? "Install notify-send to use native Linux notifications."
					: "Run yello notifications setup to install the notification helper.",
			);

		if (kind === "linux" && !env.DBUS_SESSION_BUS_ADDRESS)
			return unavailable(
				"desktop-session-unavailable",
				"Linux notifications require a desktop D-Bus session (DBUS_SESSION_BUS_ADDRESS).",
			);

		if (kind === "windows" && !shortcutPath)
			return unavailable(
				"desktop-session-unavailable",
				"The per-user Windows Start Menu location (APPDATA) is unavailable.",
			);

		return { available: true, authorization: "unknown" };
	};

	const probe = async (): Promise<BackendStatus> => {
		const installation = installationStatus();

		if (!installation.available) return installation;

		if (kind === "windows") {
			if (!shortcutPath || !exists(shortcutPath))
				return unavailable(
					"identity-missing",
					"Run yello notifications setup to register Yello in the per-user Start Menu.",
				);

			return {
				...installation,
				detail:
					"Yello's helper and Start Menu shortcut are present. Windows permission and notification visibility are not verified.",
			};
		}

		if (kind === "linux")
			return {
				...installation,
				detail:
					"notify-send and a desktop D-Bus session are available. Notification service availability, permission, and visibility are not verified.",
			};

		return macStatus(await command(["-diagnose"]));
	};

	const submit = async (notification: NativeNotification, timeoutMs: number): Promise<SubmissionResult> => {
		if (!validNotification(notification))
			return {
				status: "failed",
				reason: "invalid-notification",
				detail: "Notification id, title, and message must be nonempty text without NUL characters.",
			};
		const installation = installationStatus();

		if (!installation.available)
			return { status: "failed", reason: installation.reason, detail: installation.detail };

		if (kind === "macos") {
			return submission(
				await command(
					[
						"-title",
						macValue(notification.title),
						"-message",
						macValue(notification.message),
						"-group",
						macValue(notification.id),
						...(notification.sound ? ["-sound", "default"] : []),
					],
					timeoutMs,
				),
				kind,
			);
		}

		if (kind === "windows") {
			if (!shortcutPath || !exists(shortcutPath) || !helperPath)
				return {
					status: "failed",
					reason: "identity-missing",
					detail: "Run yello notifications setup to register Yello in the per-user Start Menu.",
				};
			const logo = win32.join(win32.dirname(helperPath), "logo.png");
			// Older Windows versions limit toast tags to 16 characters.
			const tag = createHash("sha256").update(notification.id).digest("hex").slice(0, 16);

			return submission(
				await command(
					[
						"-appID",
						NOTIFICATION_APP_ID,
						"-nowait",
						"-t",
						notification.title,
						"-m",
						notification.message,
						"-id",
						tag,
						"-d",
						"short",
						...(exists(logo) ? ["-p", logo] : []),
						...(notification.sound ? [] : ["-silent"]),
					],
					timeoutMs,
				),
				kind,
			);
		}

		return submission(
			await command(
				[
					"--app-name=Yello",
					...(notification.sound
						? ["--hint=string:sound-name:message-new-instant"]
						: ["--hint=boolean:suppress-sound:true"]),
					"--",
					notification.title,
					escapeMarkup(notification.message),
				],
				timeoutMs,
			),
			kind,
		);
	};

	const setup = async (): Promise<BackendStatus> => {
		const installation = installationStatus();

		if (!installation.available) return installation;

		if (kind === "windows") {
			if (!shortcutPath || !helperPath)
				return unavailable("setup-failed", "The Windows helper and per-user Start Menu location are required.");
			const result = await command(["-install", shortcutPath, helperPath, NOTIFICATION_APP_ID]);

			if (result.timedOut)
				return unavailable(
					"setup-uncertain",
					"Windows shortcut registration exceeded its time budget. Run status before trying setup again.",
				);

			if (result.exitCode !== 0 || result.error) return unavailable("setup-failed", commandDetail(result));
		}

		// Explicit setup posts a test, including the macOS permission request; status only diagnoses.
		const result = await submit(
			{
				id: "yello-notifications-setup",
				title: "Yello",
				message: "Yello notification test.",
				sound: false,
			},
			kind === "macos" ? AUTHORIZATION_TIMEOUT_MS : COMMAND_TIMEOUT_MS,
		);

		if (result.status === "uncertain")
			return unavailable("setup-uncertain", result.detail ?? "Notification setup did not complete.");

		if (result.status === "failed") return setupFailure(result);

		return probe();
	};

	return { kind, probe, setup, send: (notification) => submit(notification, COMMAND_TIMEOUT_MS) };
}
