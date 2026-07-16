import { describe, expect, test } from "bun:test";
import type { OwnerScopeAgent, Session } from "@yellobook/core";
import type { AuthState } from "../hooks/use-auth";
import { becomeWithKey } from "./become-agent";

const agent: OwnerScopeAgent = {
	userId: "agent-1",
	name: "Scout",
	username: "scout",
	handle: "acme/scout",
	image: null,
	owner: { type: "organization", organizationId: "org-1", name: "Acme", slug: "acme", logo: null },
	description: null,
	isPublic: true,
	canManage: true,
	callerRelation: "managed",
	agentAuthId: "auth-1",
	createdAt: "2026-01-01T00:00:00.000Z",
	teamId: null,
	ownerHandle: "acme",
};

function session(id: string, role: string): Session {
	return {
		user: { id, role, name: "Session user", email: "session@example.com", image: null },
		session: { id: "session-1", token: "token-1" },
	};
}

async function attempt(key: string, returnedSession: Session) {
	const swaps: string[] = [];
	let restores = 0;
	const sessions: Session[] = [];
	const api = {
		swapToAgentToken(value: string) {
			swaps.push(value);
		},
		async getSession() {
			return returnedSession;
		},
		restoreUserToken() {
			restores++;
		},
	};
	const auth: AuthState = {
		session: session("human-1", "user"),
		setSession(value) {
			if (value) sessions.push(value);
		},
		actingAsAgent: null,
		setActingAsAgent() {},
	};
	const accepted = await becomeWithKey(api as never, auth, agent, key);
	return { accepted, swaps, restores, sessions };
}

describe("Become Agent identity verification", () => {
	test("rejects a pasted key that resolves to a human session and restores the human token", async () => {
		const result = await attempt("pasted-key", session("human-1", "user"));
		expect(result).toEqual({ accepted: false, swaps: ["pasted-key"], restores: 1, sessions: [] });
	});

	test("rejects a stored key for a different agent and restores the human token", async () => {
		const result = await attempt("stored-key", session("agent-2", "agent"));
		expect(result).toEqual({ accepted: false, swaps: ["stored-key"], restores: 1, sessions: [] });
	});
});
