import { describe, expect, it, spyOn } from "bun:test";
import * as childProcess from "node:child_process";
import {
	createNotificationBackend,
	NOTIFICATION_APP_ID,
	runNotificationCommand,
	type NotificationBackendOptions,
	type NotificationCommand,
	type NotificationCommandResult,
} from "./backend";

const notification = { id: "event-123", title: "Yello", message: "A relevant event occurred." };

const macHelper = "/Users/person/Applications/Yello Notifications.app/Contents/MacOS/terminal-notifier";

const windowsHelper = "C:\\Users\\person\\.config\\yello\\notifications\\helper\\snoretoast.exe";

const appData = "C:\\Users\\person\\AppData\\Roaming";

const shortcut = `${appData}\\Microsoft\\Windows\\Start Menu\\Programs\\Yello.lnk`;

const ok: NotificationCommandResult = { exitCode: 0, stdout: "", stderr: "" };

const diagnostic = (permission = "authorized", identity = NOTIFICATION_APP_ID): NotificationCommandResult => ({
	...ok,
	exitCode: permission === "authorized" || permission === "provisional" ? 0 : 3,
	stdout: `terminal-notifier 3.1.0\n  bundle id           ${identity}\n  authorization       ${permission}\n  alerts              enabled\n`,
});

function fixture(options: NotificationBackendOptions, results: NotificationCommandResult[] = [ok]) {
	const commands: NotificationCommand[] = [];

	const backend = createNotificationBackend({
		exists: () => true,
		env: {},
		...options,
		run: async (command) => {
			commands.push(command);

			return results.shift() ?? ok;
		},
	});

	return { backend, commands };
}

describe("macOS notification backend", () => {
	it.each(["authorized", "provisional", "denied", "not requested yet"])(
		"diagnoses %s without requesting permission",
		async (permission) => {
			const { backend, commands } = fixture({ platform: "darwin", helperPath: macHelper }, [diagnostic(permission)]);
			const result = await backend.probe();
			expect(result.available).toBe(true);
			expect(result.authorization).toBe(
				permission === "not requested yet"
					? "not-determined"
					: permission === "provisional"
						? "authorized"
						: permission,
			);
			expect(commands.map((command) => command.args)).toEqual([["-diagnose"]]);
		},
	);

	it("rejects the upstream helper identity", async () => {
		const { backend } = fixture({ platform: "darwin", helperPath: macHelper }, [
			diagnostic("authorized", "nl.superalloy.oss.terminal-notifier"),
		]);

		expect(await backend.probe()).toMatchObject({ available: false, reason: "identity-mismatch" });
	});

	it("does not report an unrecognized permission value as available", async () => {
		const { backend } = fixture({ platform: "darwin", helperPath: macHelper }, [diagnostic("new-future-value")]);
		expect(await backend.probe()).toMatchObject({ available: false, reason: "probe-failed" });
	});

	it.each([
		"[array]",
		"(list)",
		"{dict=value;}",
		"-execute",
		"\\literal",
		'"quoted"',
		"$(touch /tmp/no) `command`\nsecond line",
	])("preserves NSUserDefaults-sensitive text as one escaped argument: %s", async (text) => {
		const { backend, commands } = fixture({ platform: "darwin", helperPath: macHelper });
		expect(await backend.send({ id: text, title: text, message: text })).toEqual({ status: "submitted" });
		expect(commands[0]?.args).toEqual(["-title", `\\${text}`, "-message", `\\${text}`, "-group", `\\${text}`]);
		expect(commands[0]?.timeoutMs).toBe(15_000);
	});

	it("requests permission only with an explicit fixed setup notification", async () => {
		const { backend, commands } = fixture({ platform: "darwin", helperPath: macHelper }, [ok, diagnostic()]);
		expect(await backend.setup()).toMatchObject({ available: true, authorization: "authorized" });
		expect(commands[0]?.args).toEqual([
			"-title",
			"\\Yello",
			"-message",
			"\\Yello notification test.",
			"-group",
			"\\yello-notifications-setup",
		]);
		expect(commands[1]?.args).toEqual(["-diagnose"]);
		expect(commands[0]?.timeoutMs).toBe(120_000);
		expect(commands[1]?.timeoutMs).toBe(15_000);
	});

	it("does not enable setup after permission denial", async () => {
		const { backend } = fixture({ platform: "darwin", helperPath: macHelper }, [
			{ ...ok, exitCode: 3 },
			diagnostic("denied"),
		]);

		expect(await backend.setup()).toMatchObject({ authorization: "denied", reason: "permission-denied" });
	});

	it("keeps a native delivery timeout uncertain and never retries", async () => {
		const { backend, commands } = fixture({ platform: "darwin", helperPath: macHelper }, [{ ...ok, exitCode: 4 }]);
		expect(await backend.send(notification)).toMatchObject({ status: "uncertain", reason: "helper-timeout" });
		expect(commands).toHaveLength(1);
	});
});

describe("Windows notification backend", () => {
	const options = { platform: "win32" as const, helperPath: windowsHelper, env: { APPDATA: appData } };

	it("registers the per-user shortcut against the stable helper and same AppID", async () => {
		const { backend, commands } = fixture(options);
		expect(await backend.setup()).toMatchObject({ available: true, authorization: "unknown" });
		expect(commands[0]?.args).toEqual(["-install", shortcut, windowsHelper, "sh.yello.notifications"]);
		expect(commands[1]?.args).toContain("Yello notification test.");
		expect(commands[1]?.timeoutMs).toBe(15_000);
	});

	it("does not enable Windows setup when the test notification is denied", async () => {
		const { backend } = fixture(options, [
			ok,
			{ ...ok, stderr: "Notifications are disabled. Reason: DisabledForApplication" },
		]);

		expect(await backend.setup()).toMatchObject({
			available: false,
			authorization: "denied",
			reason: "permission-denied",
		});
	});

	it("requires the shortcut without creating it during status or send", async () => {
		const { backend, commands } = fixture({ ...options, exists: (path) => path !== shortcut });
		expect(await backend.probe()).toMatchObject({ available: false, reason: "identity-missing" });
		expect(await backend.send(notification)).toMatchObject({ status: "failed", reason: "identity-missing" });
		expect(commands).toHaveLength(0);
	});

	it("returns after native submission without waiting for banner dismissal", async () => {
		const { backend, commands } = fixture(options, [ok]);
		expect(await backend.send(notification)).toEqual({ status: "submitted" });
		expect(commands[0]?.args).toContain("-nowait");
		expect(commands[0]?.args).toContain("-silent");
		expect(commands[0]?.args).toContain("-p");
		expect(commands[0]?.args).toContain("short");
		expect(commands[0]?.timeoutMs).toBe(15_000);
	});

	it.each([1, 2, 3])("does not confuse incompatible-helper code %s with submission", async (exitCode) => {
		const { backend } = fixture(options, [{ ...ok, exitCode }]);
		expect(await backend.send(notification)).toMatchObject({ status: "failed", reason: "submission-failed" });
	});

	it.each(["DisabledForApplication", "DisabledForUser", "DisabledByGroupPolicy", "DisabledByManifest"])(
		"treats %s as denial even when SnoreToast exits zero",
		async (reason) => {
			const { backend } = fixture(options, [{ ...ok, stderr: `Notifications are disabled.\nReason: ${reason}\n` }]);
			expect(await backend.send(notification)).toMatchObject({ status: "failed", reason: "permission-denied" });
		},
	);

	it("passes hostile content only as title/body values and bounds the toast tag", async () => {
		const { backend, commands } = fixture(options);
		const text = '-application "C:\\evil.exe" & powershell $(foo) -Embedding';
		expect(await backend.send({ id: "a".repeat(500), title: text, message: text, sound: true })).toEqual({
			status: "submitted",
		});
		const args = commands[0]!.args;
		expect(args[args.indexOf("-t") + 1]).toBe(text);
		expect(args[args.indexOf("-m") + 1]).toBe(text);
		expect(args[args.indexOf("-id") + 1]).toMatch(/^[a-f0-9]{16}$/);
		expect(args).not.toContain("-application");
		expect(args).not.toContain("-silent");
	});

	it("distinguishes failure from an uncertain timeout without retrying", async () => {
		const { backend, commands } = fixture(options, [
			{ ...ok, exitCode: -1 },
			{ ...ok, exitCode: null, timedOut: true },
		]);

		expect(await backend.send(notification)).toMatchObject({ status: "failed", reason: "submission-failed" });
		expect(await backend.send(notification)).toMatchObject({ status: "uncertain", reason: "helper-timeout" });
		expect(commands).toHaveLength(2);
	});
});

describe("optional Linux notification backend", () => {
	it("sends a setup test to establish the notification server accepts requests", async () => {
		const { backend, commands } = fixture(
			{
				platform: "linux",
				which: () => "/usr/bin/notify-send",
				env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
			},
			[{ ...ok, exitCode: 1, stderr: "Could not connect: No such file or directory" }],
		);

		expect(await backend.setup()).toMatchObject({ available: false, reason: "submission-failed" });
		expect(commands[0]?.args).toContain("Yello notification test.");
	});
	it("requires notify-send and a desktop D-Bus session without spawning for status", async () => {
		const missing = fixture({ platform: "linux", which: () => null });
		expect(await missing.backend.probe()).toMatchObject({ available: false, reason: "helper-missing" });
		const headless = fixture({ platform: "linux", which: () => "/usr/bin/notify-send" });
		expect(await headless.backend.probe()).toMatchObject({ available: false, reason: "desktop-session-unavailable" });
		expect([...missing.commands, ...headless.commands]).toHaveLength(0);
	});

	it("terminates options before content and neutralizes body markup", async () => {
		const { backend, commands } = fixture({
			platform: "linux",
			which: () => "/usr/bin/notify-send",
			env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
		});

		expect(await backend.probe()).toMatchObject({ available: true, authorization: "unknown" });
		expect(
			await backend.send({
				...notification,
				title: "--action=execute",
				message: '<a href="file:///etc/passwd">a & b</a>',
			}),
		).toEqual({ status: "submitted" });
		expect(commands[0]?.args.slice(-3)).toEqual([
			"--",
			"--action=execute",
			'&lt;a href="file:///etc/passwd"&gt;a &amp; b&lt;/a&gt;',
		]);
	});
});

describe("notification command boundary", () => {
	it("rejects invalid content before spawning", async () => {
		const { backend, commands } = fixture({ platform: "darwin", helperPath: macHelper });

		for (const message of ["", " ", "NUL\0byte"]) {
			expect(await backend.send({ ...notification, message })).toMatchObject({
				status: "failed",
				reason: "invalid-notification",
			});
		}

		expect(commands).toHaveLength(0);
	});

	it("reports unsupported hosts without spawning", async () => {
		const { backend, commands } = fixture({ platform: "freebsd" });
		expect(await backend.setup()).toMatchObject({ available: false, reason: "unsupported-platform" });
		expect(await backend.send(notification)).toMatchObject({ status: "failed", reason: "unsupported-platform" });
		expect(commands).toHaveLength(0);
	});

	it("executes arguments without shell expansion", async () => {
		const value = '$(printf injected) `printf injected` "quote"';

		const result = await runNotificationCommand({
			executable: process.execPath,
			args: ["-e", "process.stdout.write(process.argv[1])", value],
			timeoutMs: 2000,
			env: process.env,
		});

		expect(result).toMatchObject({ exitCode: 0, stdout: value });
	});

	it("bounds helper execution and distinguishes a spawn failure", async () => {
		const missing = await runNotificationCommand({
			executable: "/no/such/yello-notification-helper",
			args: [],
			timeoutMs: 1000,
			env: process.env,
		});

		expect(missing.error).toBeString();

		// A short deadline can kill the child before its first instruction on Windows.
		const spawned = spyOn(childProcess, "spawn");

		try {
			const slow = await runNotificationCommand({
				executable: process.execPath,
				args: ["-e", "setTimeout(() => {}, 10000)"],
				timeoutMs: 100,
				env: process.env,
			});

			expect(slow).toMatchObject({ exitCode: null, timedOut: true });
			expect(spawned).toHaveBeenCalledTimes(1);
			const child = spawned.mock.results[0]?.value;

			if (!(child instanceof childProcess.ChildProcess) || child.pid === undefined)
				throw new Error("Notification helper PID was not captured");
			const pid = child.pid;
			expect(() => process.kill(pid, 0)).toThrow();
		} finally {
			const child = spawned.mock.results[0]?.value;

			if (child instanceof childProcess.ChildProcess) child.kill("SIGKILL");
			spawned.mockRestore();
		}
	});
});
