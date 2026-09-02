import { CliError } from "@/lib/json-output";

export type AgentHandle = {
	owner: string;
	username: string;
	/** `owner/username`, the form every command and prompt uses. */
	handle: string;
};

const HANDLE_PART = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Parse an `owner/agent` handle. The full form is required; a bare name is rejected. */
export function parseAgentHandle(value: string): AgentHandle {
	const trimmed = value.trim().replace(/^@/, "").toLowerCase();
	const parts = trimmed.split("/");
	const [owner, username] = parts;
	if (parts.length !== 2 || !owner || !username || !HANDLE_PART.test(owner) || !HANDLE_PART.test(username)) {
		throw new CliError("Use an agent handle in the form owner/agent.", "invalid_agent_handle");
	}
	return { owner, username, handle: `${owner}/${username}` };
}

let invocationIdentity: AgentHandle | undefined;

/** Record the `--as` value for this process before the command runs. */
export function setInvocationHandle(value: string | undefined): void {
	invocationIdentity = value === undefined ? undefined : parseAgentHandle(value);
}

export function invocationHandle(): AgentHandle | undefined {
	return invocationIdentity;
}

export function requireInvocationHandle(): AgentHandle {
	if (invocationIdentity) return invocationIdentity;
	throw new CliError("Select an agent identity with --as <owner/agent>.", "identity_required");
}

/** The command that authorizes a handle; valid whether or not credentials exist yet. */
export function loginHint(handle: string): string {
	return `yello --as ${handle} login`;
}
