import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { OwnerScopeAgent, Session } from "@yellobook/core";
import { act, useMemo, useState } from "react";
import { ApiProvider } from "../hooks/use-api";
import { AuthProvider, type AuthState } from "../hooks/use-auth";
import { MessengerScreen } from "./messenger";

let destroy: (() => void) | null = null;

afterEach(async () => {
	await act(async () => destroy?.());
	destroy = null;
});

function agent(userId: string, name: string, canManage: boolean): OwnerScopeAgent {
	return {
		userId,
		name,
		username: name.toLowerCase(),
		handle: `acme/${name.toLowerCase()}`,
		image: null,
		owner: { type: "organization", organizationId: "org-1", name: "Acme", slug: "acme", logo: null },
		description: null,
		isPublic: true,
		canManage,
		callerRelation: canManage ? "managed" : "same_owner",
		agentAuthId: `auth-${userId}`,
		createdAt: "2026-01-01T00:00:00.000Z",
		teamId: null,
		ownerHandle: "acme",
	};
}

function session(userId: string, role: string): Session {
	return {
		user: { id: userId, name: userId, email: `${userId}@example.com`, role, image: null },
		session: { id: `session-${userId}`, token: `token-${userId}` },
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("MessengerScreen inventory refresh", () => {
	test("ignores a human-mode owner inventory that resolves after switching to agent mode", async () => {
		const acting = agent("agent-1", "Scout", true);
		const teammate = agent("agent-2", "Planner", false);
		const staleHumanInventory = deferred<OwnerScopeAgent[]>();
		const currentAgentInventory = deferred<OwnerScopeAgent[]>();
		let inventoryCalls = 0;
		let switchToAgent!: () => void;
		const api = {
			baseUrl: "http://example.test",
			listChats() {
				return new Promise<never[]>(() => {});
			},
			listOwnerScopeAgents() {
				inventoryCalls += 1;
				return inventoryCalls === 1 ? staleHumanInventory.promise : currentAgentInventory.promise;
			},
		};

		function Harness() {
			const [currentSession, setSession] = useState<Session | null>(session("human-1", "user"));
			const [actingAsAgent, setActingAsAgent] = useState<OwnerScopeAgent | null>(null);
			switchToAgent = () => {
				setSession(session(acting.userId, "agent"));
				setActingAsAgent(acting);
			};
			const auth = useMemo<AuthState>(
				() => ({ session: currentSession, setSession, actingAsAgent, setActingAsAgent }),
				[currentSession, actingAsAgent],
			);
			return (
				<ApiProvider value={api as never}>
					<AuthProvider value={auth}>
						<MessengerScreen onSignOut={() => {}} />
					</AuthProvider>
				</ApiProvider>
			);
		}

		const result = await testRender(<Harness />, { width: 120, height: 35 });
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(20));
		expect(inventoryCalls).toBe(1);

		await act(async () => {
			switchToAgent();
			await Bun.sleep(20);
		});
		await act(result.renderOnce);
		expect(inventoryCalls).toBe(2);
		await act(async () => {
			currentAgentInventory.resolve([acting, teammate]);
			await Bun.sleep(0);
		});

		await act(async () => {
			staleHumanInventory.resolve([agent("agent-stale", "Stale", false)]);
			await Bun.sleep(0);
		});
		await act(result.renderOnce);
		await act(async () => {
			result.mockInput.pressKey("k", { ctrl: true });
			await Bun.sleep(0);
		});
		await act(result.renderOnce);

		const frame = result.captureCharFrame();
		expect(frame).toContain("Launch Team Runtimes");
		expect(frame).not.toContain("Stale");
	});
});
