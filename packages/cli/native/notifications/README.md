# Native notification helpers

Yello invokes these helpers as separate, short-lived programs. Building and
packaging them does not register an application or request notification permission.
Application registration happens only when the user enables notifications.

## macOS

[terminal-notifier 3.1.0](https://github.com/julienXX/terminal-notifier/releases/tag/3.1.0)
is distributed under the MIT license. The verified upstream universal app bundle
is renamed to `Yello.app`, given the bundle identifier `sh.yello.notifications`,
and signed with an ad-hoc signature after replacing the upstream Apple Terminal
icon with Yello's icon. The executable is unmodified.

The archive SHA-256 is
`e969d4ae20287da1ba55495ae31dcedd8e9069deb8ce4eed24f6561a5fc3e4d5`.
The upstream copyright and license notice are included in
`licenses/terminal-notifier-MIT.txt` and the app's
`Contents/Resources/terminal-notifier-MIT.txt`. This notice is also included in
the app's resources so attribution stays with the installed app when its original
release directory is removed.

## Windows

[SnoreToast 0.9.1](https://download.kde.org/stable/snoretoast/) is distributed under
the GNU Lesser General Public License, version 3 or later. Yello builds its
source with the included Yello patch for the target architecture and a static
MSVC runtime.
The helper remains a separate executable; Yello does not link its code into the
CLI. The CMakeRC build dependency uses the MIT license.

The complete corresponding source consists of the upstream archive
`source/snoretoast-v0.9.1.tar.bz2`, with SHA-256
`04992c99267a042281ebd935c0176c8fbc7ccce4a5225bfbfb3d3754a405a560`,
and `source/snoretoast-yello.patch`. Yello's changes, dated 2026-09-21, restrict
COM server activation to the exact single `-Embedding` argument and add an
opt-in `-nowait` argument that returns after successful OS submission. Upstream's
default behavior of waiting for interaction remains available. These changes
preserve literal notification text and avoid depending on the user's banner
duration setting. The patch is checked before application during each build.
License texts are in `licenses/COPYING.LGPL-3`, `licenses/COPYING.GPL-3`, and
`licenses/cmakerc-MIT.txt`. `logo.png` is Yello's notification content icon.

To rebuild or replace the helper, extract the included source and run these
commands with Visual Studio C++ build tools, the Windows SDK, CMake, and Git installed:

```powershell
tar -xjf source/snoretoast-v0.9.1.tar.bz2
git apply --check --directory snoretoast-v0.9.1 source/snoretoast-yello.patch
git apply --directory snoretoast-v0.9.1 source/snoretoast-yello.patch
cmake -S snoretoast-v0.9.1 -B build -A x64 -DBUILD_EXAMPLES=OFF -DBUILD_STATIC_RUNTIME=ON
cmake --build build --config Release --parallel 4
```

Use `-A ARM64` for Windows ARM64. The resulting executable is
`build/bin/Release/snoretoast.exe`. It can replace the bundled `snoretoast.exe`.

## Build and validation

From the Yello repository, run `bun run --cwd packages/cli build:notifications`
on macOS or Windows. An explicit matching release target can also be passed,
such as `darwin-arm64` or `windows-x64`. Linux uses an existing `notify-send`
installation and has no bundled helper.

Build checks cover pinned downloads, signatures, architectures, and executable
startup. Windows argument checks cover the patched mode and literal `-Embedding`
in notification text and executable paths without posting a toast.
Visible delivery and OS permission behavior require a logged-in desktop
session and are separate acceptance checks.
