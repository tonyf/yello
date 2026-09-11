import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError } from "@/lib/json-output";
import { acquireProcessLease } from "@/lib/process-lease";

/** One native transport per context, including manual coordinators with different registration paths. */
export function claimNativeContext(contextKey: string) {
	const key = createHash("sha256").update(contextKey).digest("hex");

	return acquireProcessLease(
		join(homedir(), ".yello", "native-owners", `${key}.lock`),
		new CliError(
			"This native session already has a connector or manual coordinator. Use its delivery commands, or stop it before changing integration modes.",
			"native_session_in_use",
		),
	);
}
