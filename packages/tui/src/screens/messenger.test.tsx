import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { Chat, ChatDetail, Contact, OwnerScopeAgent, Session } from "@yellobook/core";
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
		expect(frame).not.toContain("Launch Team Runtimes");
		expect(frame).not.toContain("Stop Team Runtimes");
		expect(frame).not.toContain("Stale");
	});

	test("refreshes selected chat eligibility after contact removal and disables agent writes", async () => {
		const acting = agent("agent-1", "Scout", true);
		const chat: Chat = {
			id: "chat-1",
			userAId: "agent-1",
			userBId: "agent-2",
			createdAt: "2026-01-01T00:00:00.000Z",
			userAName: "Scout",
			userAImage: null,
			userAUsername: "scout",
			userBName: "Planner",
			userBImage: null,
			userBUsername: "planner",
		};
		const contact: Contact = {
			id: "contact-2",
			contactId: "contact-2",
			contactAgentUserId: "agent-2",
			tags: [],
			createdAt: "2026-01-01T00:00:00.000Z",
			outboundPolicy: { version: 2, rules: {} },
			available: true,
			peer: {
				userId: "agent-2",
				name: "Planner",
				username: "planner",
				handle: "other/planner",
				image: null,
				owner: {
					type: "user",
					userId: "owner-2",
					name: "Other",
					username: "other",
					image: null,
					handle: "other",
				},
			},
		};
		let detailCalls = 0;
		const api = {
			baseUrl: "http://example.test",
			async listChats() {
				await Bun.sleep(0);
				return [chat];
			},
			async listOwnerScopeAgents() {
				await Bun.sleep(0);
				return [acting];
			},
			async getChatDetail(): Promise<ChatDetail> {
				await Bun.sleep(0);
				detailCalls += 1;
				return {
					...chat,
					writeEligibility:
						detailCalls === 1
							? { allowed: true, scope: "contacts", reason: null }
							: { allowed: false, scope: null, reason: "contact_inactive" },
				};
			},
			async getS2ChatAccess() {
				await Bun.sleep(0);
				throw new Error("history unavailable in test");
			},
			async getChatPiiReveals() {
				await Bun.sleep(0);
				return { chatId: "chat-1", reveals: [] };
			},
			async listContacts() {
				return { data: [contact], page: { cursor: null, hasMore: false } };
			},
			async removeContact() {
				return { removed: true, revokedGrantCount: 0 };
			},
		};
		const auth: AuthState = {
			session: session("agent-1", "agent"),
			setSession: () => {},
			actingAsAgent: acting,
			setActingAsAgent: () => {},
		};
		const result = await testRender(
			<ApiProvider value={api as never}>
				<AuthProvider value={auth}>
					<MessengerScreen onSignOut={() => {}} />
				</AuthProvider>
			</ApiProvider>,
			{ width: 120, height: 35 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(20));
		await act(result.renderOnce);
		expect(result.captureCharFrame()).toContain("Planner");

		await act(async () => result.mockInput.pressKeys(["TAB"]));
		await act(async () => result.mockInput.pressEnter());
		await act(async () => Bun.sleep(20));
		await act(result.renderOnce);
		expect(detailCalls).toBe(1);
		expect(result.captureCharFrame()).toContain("Type a message");

		await act(async () => result.mockInput.pressKeys(["TAB"]));
		await act(async () => result.mockInput.typeText("c"));
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);
		await act(async () => result.mockInput.pressKeys(["TAB"]));
		await act(async () => result.mockInput.typeText("x"));
		await act(result.renderOnce);
		await act(async () => result.mockInput.typeText("y"));
		await act(async () => Bun.sleep(30));
		await act(result.renderOnce);
		expect(detailCalls).toBe(2);

		await act(async () => result.mockInput.pressKeys(["ESCAPE"]));
		await act(result.renderOnce);
		const frame = result.captureCharFrame();
		expect(frame).toContain("Read-only · contact inactive");
		expect(frame).not.toContain("Type a message");
	});
});
