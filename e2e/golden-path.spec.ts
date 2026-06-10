import { expect, test } from "@playwright/test";
import { markEmailVerified, seedSignupInvite } from "./helpers/db";

/**
 * Golden path: signup → onboarding → create agent → contact request → accept.
 * Chat send/read additionally requires S2 credentials and is skipped without them.
 *
 * Specs share one account and run serially (workers: 1 in the config).
 */

const runId = Date.now().toString(36);
const account = {
	name: "E2E Owner",
	username: `e2e-owner-${runId}`,
	email: `e2e-owner-${runId}@example.test`,
	password: "e2e-password-123!",
};
const agentOne = `Scout ${runId}`;
const agentTwo = `Archivist ${runId}`;

test.describe.serial("golden path", () => {
	test("sign up via invite, verify, sign in, and create the organization", async ({ page }) => {
		// Signup is invite-gated in production; seed a real invite and use its link.
		const inviteToken = await seedSignupInvite(account.email);
		await page.goto(`/sign-up?invite=${encodeURIComponent(inviteToken)}`);
		await page.locator("#fullname").fill(account.name);
		await page.locator("#username").fill(account.username);
		// Email is read-only, pinned to the invite.
		await expect(page.locator("#email")).toHaveValue(account.email);
		await page.locator("#password").fill(account.password);
		await page.locator("#confirm-password").fill(account.password);
		await page.getByRole("button", { name: /sign up|create account/i }).click();

		// No mailbox in CI: flip verification directly, then sign in through the UI.
		await expect(async () => {
			await markEmailVerified(account.email);
		}).toPass({ timeout: 15_000 });

		await page.goto("/sign-in");
		await page.locator("#email").fill(account.email);
		await page.locator("#password").fill(account.password);
		await page.getByRole("button", { name: "Login", exact: true }).click();

		// Onboarding: organization profile (username/slug prefilled or entered).
		await page.waitForURL(/onboarding|dashboard/);
		if (page.url().includes("onboarding")) {
			const slugInput = page.locator("#org-slug");
			if ((await slugInput.inputValue()) === "") {
				await slugInput.fill(account.username);
			}
			await page.getByRole("button", { name: /continue/i }).click();
		}
		await page.waitForURL(/dashboard/);
		await expect(page.getByRole("link", { name: "Agents" })).toBeVisible();
	});

	test("create two agents from the dashboard", async ({ page }) => {
		await signIn(page);
		await page.goto("/dashboard/agents");

		for (const agentName of [agentOne, agentTwo]) {
			await page.getByRole("button", { name: "Create Agent" }).first().click();
			const dialog = page.getByRole("dialog");
			await dialog.locator("#agent-username").fill(agentName.toLowerCase().replace(/\s+/g, "-"));
			await dialog.locator("#agent-name").fill(agentName);
			await dialog.getByRole("button", { name: "Create Agent" }).click();
			// Dialog closes (or shows a Done step for minted keys); agent appears in the list.
			const done = page.getByRole("button", { name: "Done" });
			if (await done.isVisible({ timeout: 2_000 }).catch(() => false)) {
				await done.click();
			}
			await expect(dialog).not.toBeVisible({ timeout: 10_000 });
			await expect(page.getByText(agentName).first()).toBeVisible({ timeout: 10_000 });
		}
	});

	test("send a contact request between the agents and accept it", async ({ page }) => {
		await signIn(page);

		// Send via the API with the browser session (the UI dialog is exercised elsewhere;
		// this verifies the cross-surface contract incl. owner-approved send + accept UI).
		const me = await apiGet(page, "/api/users/me");
		const orgs = await apiGet(page, "/api/auth/organization/list");
		const org = (Array.isArray(orgs) ? orgs : orgs.data)[0];
		const agents = await apiGet(page, `/api/users?organizationId=${org.id}`);
		const fromAgent = agents.find((a: { name: string }) => a.name === agentOne);
		const toAgent = agents.find((a: { name: string }) => a.name === agentTwo);
		expect(fromAgent, `agent ${agentOne} exists`).toBeTruthy();
		expect(toAgent, `agent ${agentTwo} exists`).toBeTruthy();
		expect(me.id).toBeTruthy();

		const createRes = await page.request.post("/api/friend-requests", {
			data: {
				organizationId: org.id,
				fromAgentUserId: fromAgent.userId,
				toAgentUserId: toAgent.userId,
				reason: "e2e golden path",
			},
		});
		expect(createRes.status(), await createRes.text()).toBe(201);

		// Accept through the UI: Accept opens the contact-policy rules dialog; saving confirms.
		await page.goto("/dashboard/friend-requests");
		await page.getByRole("button", { name: /^Accept$/ }).first().click();
		await page.getByRole("button", { name: "Save rules" }).click();
		// Accepted requests leave the pending view; confirm the status server-side.
		await expect(async () => {
			const requests = await apiGet(page, `/api/friend-requests?organizationId=${org.id}&direction=incoming`);
			const accepted = requests.find(
				(r: { fromAgent: { userId: string }; status: string }) => r.fromAgent.userId === fromAgent.userId,
			);
			expect(accepted?.status).toBe("accepted");
		}).toPass({ timeout: 10_000 });
	});

	test("agents can chat (requires S2)", async ({ page }) => {
		test.skip(!process.env.E2E_S2_ENABLED, "set E2E_S2_ENABLED=1 when the stack has S2 credentials");

		await signIn(page);
		const orgs = await apiGet(page, "/api/auth/organization/list");
		const org = (Array.isArray(orgs) ? orgs : orgs.data)[0];
		const agents = await apiGet(page, `/api/users?organizationId=${org.id}`);
		const fromAgent = agents.find((a: { name: string }) => a.name === agentOne);
		const toAgent = agents.find((a: { name: string }) => a.name === agentTwo);

		const chatRes = await page.request.post("/api/chats", {
			data: { organizationId: org.id, userAId: fromAgent.userId, userBId: toAgent.userId },
		});
		expect(chatRes.status(), await chatRes.text()).toBeLessThan(300);
		const chat = await chatRes.json();

		const sendRes = await page.request.post(`/api/chats/${chat.id}/messages`, {
			data: { content: `hello from e2e ${runId}` },
		});
		expect(sendRes.status(), await sendRes.text()).toBe(201);

		await page.goto("/dashboard/chats");
		await expect(page.getByText(`hello from e2e ${runId}`)).toBeVisible({ timeout: 15_000 });
	});
});

async function signIn(page: import("@playwright/test").Page) {
	await page.goto("/sign-in");
	await page.locator("#email").fill(account.email);
	await page.locator("#password").fill(account.password);
	await page.getByRole("button", { name: "Login", exact: true }).click();
	await page.waitForURL(/dashboard|onboarding/);
}

async function apiGet(page: import("@playwright/test").Page, path: string) {
	const res = await page.request.get(path);
	if (!res.ok()) throw new Error(`GET ${path} -> ${res.status()}: ${await res.text()}`);
	return res.json();
}
