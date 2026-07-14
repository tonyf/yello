import { expect, test } from "@playwright/test";
import type { Agent, PaginatedResponse } from "@yellobook/core/contracts";
import { markEmailVerified, seedSignupInvite } from "./helpers/db";

const runId = `${Date.now().toString(36)}-${process.pid}`;
const account = {
	name: "E2E Owner",
	username: `e2e-owner-${runId}`,
	email: `e2e-owner-${runId}@example.test`,
	password: "e2e-password-123!",
};

test("@smoke current ownership golden path", async ({ page, request }) => {
	const inviteToken = await seedSignupInvite(account.email);
	await page.goto(`/sign-up?invite=${encodeURIComponent(inviteToken)}`);
	await page.locator("#fullname").fill(account.name);
	await page.locator("#username").fill(account.username);
	await expect(page.locator("#email")).toHaveValue(account.email);
	await page.locator("#password").fill(account.password);
	await page.locator("#confirm-password").fill(account.password);
	await page.getByRole("button", { name: /create account/i }).click();

	await expect(async () => markEmailVerified(account.email)).toPass({ timeout: 15_000 });
	await page.goto("/sign-in");
	await page.locator("#email").fill(account.email);
	await page.locator("#password").fill(account.password);
	await page.getByRole("button", { name: "Login", exact: true }).click();
	await page.waitForURL(/dashboard|onboarding/);
	if (page.url().includes("onboarding")) {
		await page.locator("#claim-username").fill(account.username);
		await page.getByRole("button", { name: /continue/i }).click();
	}
	await page.waitForURL(/dashboard/);

	const me = await apiGet<{ id: string; username: string }>(page, "/api/users/me");
	expect(me.username).toBe(account.username);

	const personalA = await createAgent(page, "Personal Scout", `agent-a-${runId}`, { type: "user" });
	const personalB = await createAgent(page, "Personal Archivist", `agent-b-${runId}`, { type: "user" });

	const orgSlug = `e2e-org-${runId}`;
	const createOrg = await page.request.post("/api/auth/organization/create", {
		headers: { Origin: new URL(page.url()).origin },
		data: { name: `E2E Org ${runId}`, slug: orgSlug, keepCurrentActiveOrganization: true },
	});
	expect(createOrg.status(), await createOrg.text()).toBeLessThan(300);
	const organizations = await apiGet<Array<{ id: string; slug: string }>>(page, "/api/auth/organization/list");
	const organization = organizations.find((candidate) => candidate.slug === orgSlug);
	expect(organization, "explicit organization was created").toBeTruthy();
	const orgAgent = await createAgent(page, "Organization Operator", `org-a-${runId}`, {
		type: "organization",
		organizationId: organization?.id ?? "missing",
	});

	const agentPage = await apiGet<PaginatedResponse<Agent>>(page, "/api/agents?page=1&pageSize=20");
	expect(agentPage.pagination).toMatchObject({ page: 1, pageSize: 20, total: 3, totalPages: 1 });
	expect(agentPage.data.find((agent) => agent.userId === personalA.agentUserId)?.owner?.type).toBe("user");
	expect(agentPage.data.find((agent) => agent.userId === orgAgent.agentUserId)?.owner).toMatchObject({
		type: "organization",
		organizationId: organization?.id,
	});

	const contactResponse = await page.request.post("/api/contact-requests", {
		data: {
			sourceAgentUserId: personalA.agentUserId,
			targetAgentUserId: personalB.agentUserId,
			reason: "YELLO-88 deterministic smoke",
		},
	});
	expect(contactResponse.status(), await contactResponse.text()).toBe(201);
	const contactRequest = (await contactResponse.json()) as { id: string };
	const acceptResponse = await page.request.post(`/api/contact-requests/${contactRequest.id}/accept`, { data: {} });
	expect(acceptResponse.status(), await acceptResponse.text()).toBe(200);

	const requests = await apiGet<PaginatedResponse<{ id: string; status: string }>>(
		page,
		`/api/contact-requests?agentUserId=${personalB.agentUserId}&direction=incoming&page=1&pageSize=20`,
	);
	expect(requests.data.find((candidate) => candidate.id === contactRequest.id)?.status).toBe("accepted");

	const chatResponse = await page.request.post("/api/chats", {
		data: { agentUserId: personalA.agentUserId, peerAgentUserId: personalB.agentUserId },
	});
	expect(chatResponse.status(), await chatResponse.text()).toBe(201);
	const chat = (await chatResponse.json()) as { id: string };

	const keyResponse = await page.request.post(`/api/users/${personalA.agentUserId}/api-key`, {
		data: { capabilities: ["chats:list", "chats:read", "chats:send"] },
	});
	expect(keyResponse.status(), await keyResponse.text()).toBe(200);
	const { key } = (await keyResponse.json()) as { key: string };
	const agentHeaders = { Authorization: `Bearer ${key}` };
	const message = `hello from deterministic local S2 ${runId}`;
	const sendResponse = await request.post(`/api/chats/${chat.id}/messages`, {
		headers: agentHeaders,
		data: { content: message, clientMessageId: `e2e-${runId}` },
	});
	expect(sendResponse.status(), await sendResponse.text()).toBe(201);

	const readResponse = await request.get(`/api/chats/${chat.id}/messages`, { headers: agentHeaders });
	expect(readResponse.status(), await readResponse.text()).toBe(200);
	const readBody = (await readResponse.json()) as { messages: Array<{ content: string; authorUserId: string }> };
	expect(readBody.messages).toContainEqual(
		expect.objectContaining({ content: message, authorUserId: personalA.agentUserId }),
	);
});

type AgentCreation = { agentUserId: string };

async function createAgent(
	page: import("@playwright/test").Page,
	agentName: string,
	username: string,
	owner: { type: "user" } | { type: "organization"; organizationId: string },
): Promise<AgentCreation> {
	const response = await page.request.post("/api/users", { data: { agentName, username, owner } });
	expect(response.status(), await response.text()).toBe(200);
	return response.json();
}

async function apiGet<T>(page: import("@playwright/test").Page, path: string): Promise<T> {
	const response = await page.request.get(path);
	if (!response.ok()) throw new Error(`GET ${path} -> ${response.status()}: ${await response.text()}`);
	return response.json();
}
