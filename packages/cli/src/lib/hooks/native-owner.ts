import { CliError } from "@/lib/json-output";
import { nativeOwnerPath } from "@/lib/paths";
import { acquireProcessLease } from "@/lib/process-lease";

/** One native transport per context, including manual coordinators with different registration paths. */
export function claimNativeContext(contextKey: string) {
	return acquireProcessLease(
		nativeOwnerPath(contextKey),
		new CliError(
			"This native session already has a connector or manual coordinator. Use its delivery commands, or stop it before changing integration modes.",
			"native_session_in_use",
		),
	);
}
