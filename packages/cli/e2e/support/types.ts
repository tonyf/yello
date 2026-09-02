export type ProcessStream = "stdout" | "stderr";

export type ProcessResult = {
	exitCode: number;
	stdout: string;
	stderr: string;
};

export type CliResult = ProcessResult & {
	json?: unknown;
};

export type SpawnOptions = {
	env?: Record<string, string>;
	/** Run as the human session even when the client has an agent identity. */
	human?: boolean;
};

export type RunOptions = SpawnOptions & {
	timeoutMs?: number;
};

export type HumanFixture = {
	userId: string;
	username: string;
	email: string;
	cookie: string;
};

export type HumanFixtures = {
	alice: HumanFixture;
	bob: HumanFixture;
};

export type HumanSession = {
	session: { userId: string; [key: string]: unknown };
	user: { id: string; [key: string]: unknown };
};

export type PendingApproval = Record<string, unknown>;
export type AgentProfile = {
	id: string;
	name: string;
	username: string;
	visibility: "private" | "organization" | "public";
	userId: string;
	agentAuthId: string | null;
	[key: string]: unknown;
};
