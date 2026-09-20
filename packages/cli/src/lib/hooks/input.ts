import { isAbsolute } from "node:path";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { resolveSessionContext } from "@/lib/session-context";

export type HookHost = "codex" | "claude" | "pi" | "hermes";

export function hookHost(value: string): HookHost {
	if (value !== "codex" && value !== "claude" && value !== "pi" && value !== "hermes")
		throw new CliError("Use --via codex, --via claude, --via pi, or --via hermes.", "invalid_arguments");

	return value;
}

export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export function parseHookInput(text: string, via: HookHost, events: readonly HookEvent[] = ["SessionStart"]) {
	if (Buffer.byteLength(text) > 65536) throw new CliError("Hook input exceeds 64 KiB.", "invalid_hook_input");
	let raw: unknown;

	try {
		raw = JSON.parse(text);
	} catch {
		throw new CliError("Hook input must be one JSON object.", "invalid_hook_input");
	}

	const parsed = z
		.object({
			hook_event_name: z.enum(HOOK_EVENTS).refine((event) => events.includes(event)),
			session_id: z.string(),
			cwd: z.string().refine(isAbsolute),
			source: z.string().optional(),
		})
		.safeParse(raw);

	if (!parsed.success)
		throw new CliError(`${events.join(" or ")} requires a session_id and an absolute cwd.`, "invalid_hook_input");
	const input = parsed.data;

	const context = resolveSessionContext(
		undefined,
		via === "codex"
			? { CODEX_THREAD_ID: input.session_id }
			: via === "claude"
				? { CLAUDE_CODE_SESSION_ID: input.session_id }
				: via === "pi"
					? { PI_SESSION_ID: input.session_id }
					: { HERMES_SESSION_ID: input.session_id },
	);

	return { context, cwd: input.cwd, event: input.hook_event_name };
}

export async function readHookInput(signal: AbortSignal) {
	const reader = Bun.stdin.stream().getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;

	const cancel = () => {
		void reader.cancel();
	};

	signal.addEventListener("abort", cancel, { once: true });

	try {
		for (;;) {
			signal.throwIfAborted();
			const chunk = await reader.read();

			if (chunk.done) break;
			bytes += chunk.value.byteLength;

			if (bytes > 65536) throw new CliError("Hook input exceeds 64 KiB.", "invalid_hook_input");
			chunks.push(chunk.value);
		}

		signal.throwIfAborted();

		return Buffer.concat(chunks).toString("utf8");
	} finally {
		signal.removeEventListener("abort", cancel);
		await reader.cancel();
	}
}
