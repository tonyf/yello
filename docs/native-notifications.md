# Native notifications

YELLO-207 adds local OS notification infrastructure. It does not subscribe to server events or choose
which chats, agent actions, or account events should notify a person.

## User commands

```sh
yello notifications setup
yello notifications status
yello notifications send --title "Yello" --message "Ready for review"
yello notifications disable
```

Setup installs a user-owned native helper and sends a setup notification. macOS may ask for notification
permission. Status never prompts. These commands need no account login or agent selection. They run on
the computer executing the CLI: a remote SSH host cannot notify a different computer's desktop.

The preference and operation lease live in `~/.config/yello/notifications`, independent of
`YELLO_CONFIG_DIR` and harness session. Setup, sends, and disable serialize through the same process
lease. This bounds helper concurrency to one per OS user while an operation runs; nothing remains
listening between operations. Dead process owners can be reclaimed using the existing CLI lease.

Disable prevents new submissions through Yello. It does not revoke OS permission or erase notifications
already handed to the OS. Run setup again to enable. OS settings and Focus/Do Not Disturb always control
whether an accepted notification is visible or audible.

## Platform backends

- **macOS:** terminal-notifier 3.1.0, packaged as a signed `Yello.app` with bundle ID
  `sh.yello.notifications`, installed at `~/Applications/Yello Notifications.app`. This uses Apple's
  UserNotifications API and Yello's own permission identity. Read-only diagnostics distinguish missing
  helper, unavailable desktop session, and authorization. The helper is ad-hoc signed like the CLI;
  this is not Developer ID signing or notarization.
- **Windows:** SnoreToast 0.9.1, built for the native release architecture. Setup registers a per-user
  Start Menu shortcut with the same Yello AppUserModelID used when posting. The helper and its license
  and corresponding source are distributed alongside the CLI. A successful probe cannot establish
  whether Windows will show a banner; submission inspects both exit status and disabled-notification
  diagnostics. A small bundled source patch gives Yello a submission-only mode, independent of banner
  duration or dismissal, and limits COM activation dispatch to its exact invocation so notification
  text cannot select it.
- **Linux:** optional `notify-send` from the desktop's libnotify package and a desktop D-Bus session.
  Yello does not install system packages. Availability does not prove notification permission or display.

These are user-session helpers, not privileged system services. Windows services run outside the user's
interactive session, and macOS system daemons are inappropriate for GUI work. The OS owns queued and
displayed notifications. A future account event subscription can call the same local API and, if needed,
have one user-level listener with its own lifecycle. No harness hooks are changed by this groundwork.

## Calling from Yello code

`NotificationService.send({ title, message, id?, sound? })` is the common entry point. It checks the
current preference and backend before each submission. IDs are opaque correlation identifiers; they
are not durable exactly-once receipts. Do not infer cross-platform deduplication from an ID.

Success means **submitted to the OS**, not displayed or read. A timeout with an unknown outcome raises
`notification_outcome_unknown` and is never automatically retried. The caller must preserve that
distinction rather than retrying and risking duplicate alerts. Busy operations fail before submission
after a bounded wait. Notification text is not saved in Yello's settings, returned in success output,
or exported through CLI telemetry. Native OS notification history can retain displayed content.

Notification arguments are passed directly to native helpers without a shell. No native helper command
execution, arbitrary activation action, or URL option is exposed. macOS's additional NSUserDefaults
argument parsing is handled by the platform adapter.

## Build and acceptance

Standalone releases bundle the platform helper in a sibling `notifications` directory. Installers keep
that directory with the release. Source development runs `bun run --cwd packages/cli build:notifications`
before setup. The currently disabled npm distribution does not acquire native helpers automatically.

Automated validation covers permission failures, missing/headless backends, literal argument handling,
concurrent callers, disabled preferences, unknown submission outcomes, and native helper packaging.
An interactive platform check must additionally confirm Yello attribution, permission grant/denial,
banner delivery, dismissal, sound, and suppression by OS Focus settings. Build checks cannot establish
those presentation outcomes.

## Sources

- [Apple notification authorization](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications)
- [Apple daemon versus agent guidance](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/DesigningDaemons.html)
- [Microsoft interactive services](https://learn.microsoft.com/en-us/windows/win32/services/interactive-services)
- [Microsoft desktop notification application identity](https://learn.microsoft.com/en-us/windows/win32/shell/enable-desktop-toast-with-appusermodelid)
- [terminal-notifier 3.1.0 documentation](https://github.com/julienXX/terminal-notifier/tree/3.1.0)
- [SnoreToast](https://github.com/KDE/snoretoast) and [KDE source releases](https://download.kde.org/stable/snoretoast/)

## Task record

2026-09-21: Implementation authorized by YELLO-207. Scope is shared local notification infrastructure,
macOS and Windows packaging, optional Linux, and explicit user setup. No automatic event policy or
background subscription is included. CLI source changes trigger an automatic release after merge to
main, so merge requires explicit release authorization after review and validation.

Local evidence: macOS 27.0 arm64 native helper built and signed; status reported the initial lack of
permission and then denial without enabling Yello. After the user enabled Yello in System Settings,
setup and send succeeded, and the user confirmed the visible "Yello notification test" banner.
Windows interactive delivery, audible sound, and OS Focus suppression remain acceptance checks;
Windows helpers are compiled during release packaging. Automated runtime tests run only on Linux;
Windows notification contracts remain available as local tests.
