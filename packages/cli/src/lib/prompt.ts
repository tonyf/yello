import { createInterface } from "node:readline/promises";

/**
 * Interactive yes/no gate for `orgs remove`, the one human-facing destructive
 * command that asks before acting.
 * Without a TTY on both ends there is nobody to answer, so the caller's
 * `fallback` decides instead of blocking a piped or daemonized session.
 */
export async function confirm(message: string, options: { default: boolean; fallback: boolean }): Promise<boolean> {
	if (!process.stdin.isTTY || !process.stdout.isTTY) return options.fallback;

	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = (await rl.question(`${message} ${options.default ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
		if (!answer) return options.default;
		return answer === "y" || answer === "yes";
	} finally {
		rl.close();
	}
}
