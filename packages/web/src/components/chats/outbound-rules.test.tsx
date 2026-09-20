import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPiiReport } from "@yellobook/privacy/detect";
import type { OutboundRuleSet } from "@yellobook/server/outbound-rules";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ruleKeys } from "@/lib/outbound-rule-queries";
import { browserPii } from "@/lib/privacy/client";
import { OutboundRulesTab } from "./outbound-rules";

const billing = vi.hoisted(() => ({ setActive: vi.fn(), refetch: vi.fn(), navigate: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/auth-client", () => ({ authClient: { organization: { setActive: billing.setActive } } }));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => billing.navigate }));

vi.mock("autumn-js/react", () => ({ useCustomer: () => ({ refetch: billing.refetch }) }));

vi.mock("sonner", () => ({ toast: { error: billing.error, success: vi.fn() } }));

const direction = { chatId: crypto.randomUUID(), senderAgentId: crypto.randomUUID(), viewerId: crypto.randomUUID() };

const rule = { id: crypto.randomUUID(), title: "Pricing", instruction: "Do not offer discounts.", enabled: true };

let saved: OutboundRuleSet;

let client: QueryClient;

const fetchMock = vi.fn<typeof fetch>();

const requests: { url: string; method: string; body: unknown }[] = [];

let failSave = false;

let failLoad = false;

beforeEach(() => {
	vi.spyOn(browserPii, "detect").mockImplementation((content) => createPiiReport(content, []));
	vi.clearAllMocks();
	billing.setActive.mockResolvedValue({ error: null });
	billing.refetch.mockResolvedValue(undefined);
	billing.navigate.mockResolvedValue(undefined);
	saved = {
		...direction,
		recipientAgentId: crypto.randomUUID(),
		revision: 1,
		rules: [rule],
		updatedAt: null,
		authoringAvailable: true,
		access: { status: "included", organizationId: null, requiredPlanIds: ["standard", "org"] },
	};
	client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	requests.length = 0;
	failSave = false;
	failLoad = false;
	fetchMock.mockImplementation(async (input, init) => {
		const url = String(input),
			method = init?.method ?? "GET";

		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		requests.push({ url, method, body });

		if (url.includes("/rejections")) return Response.json({ data: [], nextCursor: null });

		if (url.endsWith("/evaluate"))
			return Response.json({
				outcome: "rejected",
				policyRevision: 1,
				saved: false,
				results: [
					{
						id: rule.id,
						title: rule.title,
						instruction: rule.instruction,
						outcome: "violates",
						reasonCode: "rule_violated",
						confidence: 0.99,
						probabilities: { complies: 0, violates: 1, insufficient_context: 0 },
					},
				],
			});

		if (method === "PUT") {
			if (failSave) return Response.json({ message: "Temporary save error" }, { status: 503 });
			saved = { ...saved, rules: body.rules, revision: saved.revision + 1 };
		}

		if (failLoad) return Response.json({ message: "No access" }, { status: 404 });

		return Response.json(saved);
	});
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.restoreAllMocks();
	cleanup();
	client.clear();
	vi.unstubAllGlobals();
});

function mount(senderAgentId = direction.senderAgentId) {
	return render(
		<QueryClientProvider client={client}>
			<OutboundRulesTab {...direction} senderAgentId={senderAgentId} senderName="Alice" recipientName="Bob" />
		</QueryClientProvider>,
	);
}

async function editTitle(value: string) {
	const title = await screen.findByLabelText("Title");
	fireEvent.change(title, { target: { value } });
	await waitFor(() => expect(title).toHaveValue(value));
}

test("can load older blocked sends after a page of successful attempts", async () => {
	const fetchDefault = fetchMock.getMockImplementation()!;
	fetchMock.mockImplementation(async (input, init) => {
		const url = String(input);

		if (!url.includes("/rejections")) return fetchDefault(input, init);

		return url.includes("cursor=")
			? Response.json({
					data: [
						{
							id: crypto.randomUUID(),
							operationId: crypto.randomUUID(),
							policyRevision: 1,
							createdAt: new Date().toISOString(),
							outcome: "unavailable",
							results: [],
						},
					],
					nextCursor: null,
				})
			: Response.json({ data: [], nextCursor: "older-events" });
	});
	mount();
	expect(
		await screen.findByText("No blocked sends in these attempts. Load older attempts to look further back."),
	).toBeVisible();
	fireEvent.click(screen.getByRole("button", { name: "Load older attempts" }));
	expect(await screen.findByText(/Validation unavailable.*No message was sent/)).toBeVisible();
	expect(screen.queryByRole("button", { name: "Load older attempts" })).not.toBeInTheDocument();
});

test("tests the draft only on click and marks results stale without publishing", async () => {
	mount();
	await editTitle("My pricing rule");
	fireEvent.change(screen.getByLabelText("Test a message"), { target: { value: "I can offer a discount." } });
	expect(requests.every((request) => request.method === "GET")).toBe(true);
	await userEvent.click(screen.getByRole("button", { name: "Test message" }));
	expect(await screen.findByText("No message would be sent.")).toBeVisible();
	expect(screen.getByText("Blocked")).toBeVisible();
	expect(requests.find((request) => request.url.endsWith("/evaluate"))?.body).toMatchObject({
		content: "I can offer a discount.",
		pii: await createPiiReport("I can offer a discount.", []),
		draftRules: [{ title: "My pricing rule" }],
		expectedRevision: 1,
	});
	fireEvent.change(screen.getByLabelText("Test a message"), { target: { value: "Revised message" } });
	expect(await screen.findByText(/Result is out of date/)).toBeVisible();
	expect(requests.filter((request) => request.method === "POST")).toHaveLength(1);
});

test("preserves a draft and sample on save failure and when leaving and returning", async () => {
	const mounted = mount();
	await editTitle("Local draft");
	fireEvent.change(screen.getByLabelText("Test a message"), { target: { value: "Sample stays" } });
	failSave = true;
	await userEvent.click(screen.getByRole("button", { name: "Save rules" }));
	expect(await screen.findByText("Rules were not saved")).toBeVisible();
	mounted.unmount();
	mount();
	expect(await screen.findByLabelText("Title")).toHaveValue("Local draft");
	expect(screen.getByLabelText("Test a message")).toHaveValue("Sample stays");
});

test("a remote revision never overwrites edited rules and requires explicit resolution", async () => {
	mount();
	await editTitle("My local version");
	saved = { ...saved, revision: 2, rules: [{ ...rule, title: "Remote version" }] };
	act(() => client.setQueryData(ruleKeys.direction(direction), saved));
	expect(await screen.findByText("Saved rules changed elsewhere")).toBeVisible();
	expect(screen.getByLabelText("Title")).toHaveValue("My local version");
	expect(screen.getByText("Remote version")).toBeVisible();
	expect(screen.getByRole("button", { name: "Save rules" })).toBeDisabled();
	await userEvent.click(screen.getByRole("button", { name: "Keep my draft and use this revision" }));
	await userEvent.click(screen.getByRole("button", { name: "Save rules" }));
	await waitFor(() => expect(screen.getByText("Saved revision 3")).toBeVisible());
	expect(requests.find((request) => request.method === "PUT")?.body).toMatchObject({
		expectedRevision: 2,
		rules: [{ title: "My local version" }],
	});
});

test("clean editors follow saved updates and opposite directions have separate drafts", async () => {
	const mounted = mount();
	await screen.findByLabelText("Title");
	saved = { ...saved, revision: 2, rules: [{ ...rule, title: "New saved" }] };
	act(() => client.setQueryData(ruleKeys.direction(direction), saved));
	expect(await screen.findByLabelText("Title")).toHaveValue("New saved");
	await editTitle("Private local draft");
	mounted.unmount();
	mount(crypto.randomUUID());
	expect(await screen.findByLabelText("Title")).toHaveValue("New saved");
});

test("a loading failure offers retry and never renders empty rules", async () => {
	failLoad = true;
	mount();
	expect(await screen.findByText("Outbound rules could not be loaded")).toBeVisible();
	expect(screen.queryByText(/No custom rules/)).toBeNull();
	failLoad = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(await screen.findByLabelText("Title")).toHaveValue("Pricing");
});

test("disabling the final enabled rule warns before save and remains possible with authoring off", async () => {
	saved = { ...saved, authoringAvailable: false };
	mount();
	await screen.findByLabelText("Title");
	expect(screen.getByRole("button", { name: "Add rule" })).toBeDisabled();
	await userEvent.click(screen.getByRole("switch", { name: "Enabled" }));
	expect(await screen.findByText("Custom rule checking will stop")).toBeVisible();
	expect(screen.getByRole("button", { name: "Save rules" })).toBeEnabled();
});

test("an owner can disable one rule while retaining another during an authoring outage", async () => {
	const second = { ...rule, id: crypto.randomUUID(), title: "Second rule" };
	saved = { ...saved, authoringAvailable: false, rules: [rule, second] };
	mount();
	await screen.findAllByLabelText("Title");
	await userEvent.click(screen.getAllByRole("switch", { name: "Enabled" })[0]);
	expect(screen.getByRole("button", { name: "Save rules" })).toBeEnabled();
	await userEvent.click(screen.getByRole("button", { name: "Save rules" }));
	await waitFor(() => expect(requests.some((request) => request.method === "PUT")).toBe(true));
	expect(requests.find((request) => request.method === "PUT")?.body).toMatchObject({
		rules: [
			{ id: rule.id, enabled: false },
			{ id: second.id, enabled: true },
		],
	});
});

test.each([true, false])(
	"cannot save text edits to a disabled rule during an authoring outage (previously enabled: %s)",
	async (enabled) => {
		saved = { ...saved, authoringAvailable: false, rules: [{ ...rule, enabled }] };
		mount();
		await editTitle("Changed title");

		if (enabled) await userEvent.click(screen.getByRole("switch", { name: "Enabled" }));

		expect(screen.getByRole("button", { name: "Save rules" })).toBeDisabled();
		expect(requests.some((request) => request.method === "PUT")).toBe(false);
		await editTitle(rule.title);
		await userEvent.click(screen.getByRole("button", { name: "Remove Pricing" }));
		expect(screen.getByRole("button", { name: "Save rules" })).toBeEnabled();
	},
);

test("Free disables rule creation and testing but lets the owner disable saved rules", async () => {
	saved = { ...saved, authoringAvailable: false, access: { ...saved.access, status: "upgrade_required" } };
	mount();
	await screen.findByText("Outbound rules require a paid plan");
	expect(screen.getByRole("button", { name: "Add rule" })).toBeDisabled();
	fireEvent.change(screen.getByLabelText("Test a message"), { target: { value: "A message" } });
	expect(screen.getByRole("button", { name: "Test message" })).toBeDisabled();
	await editTitle("Cannot save a changed rule");
	expect(screen.getByRole("button", { name: "Save rules" })).toBeDisabled();
	await editTitle(rule.title);
	await userEvent.click(screen.getByRole("switch", { name: "Enabled" }));
	expect(screen.getByRole("button", { name: "Save rules" })).toBeEnabled();
	await userEvent.click(screen.getByRole("button", { name: "Save rules" }));
	await waitFor(() => expect(saved.rules[0]?.enabled).toBe(false));
});

test.each([null, "90000000-0000-4000-8000-000000000001"])(
	"opens billing in the sender's scope %s",
	async (organizationId) => {
		saved = {
			...saved,
			authoringAvailable: false,
			access: { ...saved.access, status: "upgrade_required", organizationId },
		};
		mount();
		await userEvent.click(await screen.findByRole("button", { name: "View plans" }));
		await waitFor(() =>
			expect(billing.navigate).toHaveBeenCalledWith({
				to: "/dashboard/settings/$view",
				params: { view: "billing" },
			}),
		);
		expect(billing.setActive).toHaveBeenCalledWith({ organizationId });
		expect(billing.setActive.mock.invocationCallOrder[0]).toBeLessThan(billing.refetch.mock.invocationCallOrder[0]);
		expect(billing.refetch.mock.invocationCallOrder[0]).toBeLessThan(billing.navigate.mock.invocationCallOrder[0]);
	},
);

test("a failed scope switch keeps the user in the editor", async () => {
	saved = { ...saved, authoringAvailable: false, access: { ...saved.access, status: "upgrade_required" } };
	billing.setActive.mockResolvedValue({ error: { message: "Scope is unavailable" } });
	mount();
	await userEvent.click(await screen.findByRole("button", { name: "View plans" }));
	await waitFor(() => expect(billing.error).toHaveBeenCalledWith("Scope is unavailable"));
	expect(billing.navigate).not.toHaveBeenCalled();
	expect(billing.refetch).not.toHaveBeenCalled();
});

test("billing outages explain blocked sends without offering an upgrade", async () => {
	saved = { ...saved, authoringAvailable: false, access: { ...saved.access, status: "billing_unavailable" } };
	mount();
	expect(await screen.findByText("Billing is temporarily unavailable")).toBeVisible();
	expect(screen.getByText(/Messages governed by your saved rules stay unsent/)).toBeVisible();
	expect(screen.queryByRole("button", { name: "View plans" })).toBeNull();
	await userEvent.click(screen.getByRole("switch", { name: "Enabled" }));
	expect(screen.getByRole("button", { name: "Save rules" })).toBeEnabled();
});

test("does not upload a preview candidate when local detection fails", async () => {
	vi.mocked(browserPii.detect).mockRejectedValueOnce(new Error("Privacy check canceled. Nothing was sent."));
	mount();
	await screen.findByLabelText("Title");
	fireEvent.change(screen.getByLabelText("Test a message"), { target: { value: "Private candidate" } });
	await userEvent.click(screen.getByRole("button", { name: "Test message" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Test message" })).toBeEnabled());
	expect(screen.getByLabelText("Test a message")).toHaveValue("Private candidate");
	expect(requests.some((request) => request.url.endsWith("/evaluate"))).toBe(false);
});
