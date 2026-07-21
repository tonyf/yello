import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { Contact, ListContactsOptions, OwnerScopeAgent } from "@yellobook/core";
import { act } from "react";
import { ApiProvider } from "../hooks/use-api";
import { ContactsOverlay } from "./contacts";

let destroy: (() => void) | null = null;

afterEach(async () => {
	await act(async () => destroy?.());
	destroy = null;
});

const source: OwnerScopeAgent = {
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

function contact(userId: string, name: string): Contact {
	return {
		id: `contact-${userId}`,
		contactId: `contact-${userId}`,
		contactAgentUserId: userId,
		tags: [],
		createdAt: "2026-01-01T00:00:00.000Z",
		outboundPolicy: { version: 2, rules: {} },
		available: true,
		peer: {
			userId,
			name,
			username: name.toLowerCase(),
			handle: `other/${name.toLowerCase()}`,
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
}

describe("ContactsOverlay", () => {
	test("debounces source-scoped search, shows failures, and closes with escape", async () => {
		const calls: ListContactsOptions[] = [];
		let closes = 0;
		const api = {
			async listContacts(options: ListContactsOptions) {
				calls.push(options);
				throw new Error("contacts offline");
			},
		};
		const result = await testRender(
			<ApiProvider value={api as never}>
				<ContactsOverlay
					source={source}
					revision={0}
					onClose={() => closes++}
					onStartChat={() => {}}
					onChanged={() => {}}
				/>
			</ApiProvider>,
			{ width: 90, height: 30 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);
		expect(result.captureCharFrame()).toContain("contacts offline");

		await act(async () => result.mockInput.typeText("planner"));
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);
		expect(calls.at(-1)).toMatchObject({ agentUserId: "agent-1", q: "planner" });

		await act(async () => result.mockInput.pressKeys(["ESCAPE"]));
		await act(async () => Bun.sleep(50));
		await act(result.renderOnce);
		expect(closes).toBe(1);
	});

	test("typing action hotkeys in a loaded contact query never starts, removes, confirms, or paginates", async () => {
		const calls: ListContactsOptions[] = [];
		let starts = 0;
		let removes = 0;
		const api = {
			async listContacts(options: ListContactsOptions) {
				calls.push(options);
				return {
					data: [contact("agent-2", "Planner")],
					pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
				};
			},
			async removeContact() {
				removes++;
				return { removed: true, revokedGrantCount: 0 };
			},
		};
		const result = await testRender(
			<ApiProvider value={api as never}>
				<ContactsOverlay
					source={source}
					revision={0}
					onClose={() => {}}
					onStartChat={() => starts++}
					onChanged={() => {}}
				/>
			</ApiProvider>,
			{ width: 90, height: 30 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);

		await act(async () => result.mockInput.typeText("nxyl"));
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);

		expect(starts).toBe(0);
		expect(removes).toBe(0);
		expect(calls.at(-1)?.q).toBe("nxyl");
		expect(calls.some((call) => call.page && call.page > 1)).toBe(false);
		expect(result.captureCharFrame()).not.toContain("Remove Planner?");
	});

	test("paginates routed contact focus until the exact peer is selected", async () => {
		const calls: ListContactsOptions[] = [];
		const started: string[] = [];
		const api = {
			async listContacts(options: ListContactsOptions) {
				calls.push(options);
				return options.page === 2
					? {
							data: [contact("agent-target", "Target")],
							pagination: { page: 2, pageSize: 100, total: 2, totalPages: 2 },
						}
					: {
							data: [contact("agent-other", "Other")],
							pagination: { page: 1, pageSize: 100, total: 2, totalPages: 2 },
						};
			},
		};
		const result = await testRender(
			<ApiProvider value={api as never}>
				<ContactsOverlay
					source={source}
					focusPeerUserId="agent-target"
					revision={0}
					onClose={() => {}}
					onStartChat={(peer) => started.push(peer.userId)}
					onChanged={() => {}}
				/>
			</ApiProvider>,
			{ width: 90, height: 30 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);

		expect(calls.map((call) => call.page)).toEqual([1, 2]);
		expect(result.captureCharFrame()).toContain("Target");
		await act(async () => result.mockInput.pressKeys(["TAB"]));
		await act(async () => result.mockInput.typeText("n"));
		await act(result.renderOnce);
		expect(started).toEqual(["agent-target"]);
	});

	test("ignores hidden contact actions while the resize fallback is visible", async () => {
		let closes = 0;
		let starts = 0;
		let removes = 0;
		const calls: ListContactsOptions[] = [];
		const api = {
			async listContacts(options: ListContactsOptions) {
				calls.push(options);
				return {
					data: [contact("agent-2", "Planner")],
					pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
				};
			},
			async removeContact() {
				removes++;
				return { removed: true, revokedGrantCount: 0 };
			},
		};
		const result = await testRender(
			<ApiProvider value={api as never}>
				<ContactsOverlay
					source={source}
					revision={0}
					onClose={() => closes++}
					onStartChat={() => starts++}
					onChanged={() => {}}
				/>
			</ApiProvider>,
			{ width: 30, height: 10 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);
		expect(result.captureCharFrame()).toContain("Resize the terminal");

		await act(async () => result.mockInput.pressKeys(["TAB"]));
		await act(async () => result.mockInput.typeText("xynl"));
		await act(result.renderOnce);

		expect(removes).toBe(0);
		expect(starts).toBe(0);
		expect(calls.some((call) => call.page && call.page > 1)).toBe(false);
		expect(result.captureCharFrame()).not.toContain("Remove Planner?");

		await act(async () => result.mockInput.pressKeys(["ESCAPE"]));
		await act(async () => Bun.sleep(50));
		await act(result.renderOnce);
		expect(closes).toBe(1);
	});
});
