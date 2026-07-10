import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiKeysCard } from "@/components/agents/api-keys-card";

const AGENT_USER_ID = "agent-user-1";

const DEFAULT_CAPABILITIES = [
	"profile:read",
	"contacts:list",
	"contacts:request",
	"chats:list",
	"chats:create",
	"chats:read",
	"chats:send",
	"presence:read",
	"presence:write",
];

const ALL_CAPABILITIES = [
	"profile:read",
	"profile:update",
	"contacts:list",
	"contacts:request",
	"contacts:approve",
	"contacts:remove",
	"chats:list",
	"chats:create",
	"chats:read",
	"chats:send",
	"chats:presence",
	"presence:read",
	"presence:write",
	"data:request",
	"data:share",
	"data:approve",
];

function jsonResponse(body: unknown, status = 200) {
	return {
		ok: status < 400,
		status,
		json: async () => body,
	} as Response;
}

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
vi.stubGlobal("fetch", fetchMock);

function renderCard() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<ApiKeysCard agentUserId={AGENT_USER_ID} />
		</QueryClientProvider>,
	);
}

afterEach(() => {
	fetchMock.mockReset();
});

describe("ApiKeysCard", () => {
	test("renders the full capability list with the chat + contacts defaults checked", () => {
		renderCard();

		for (const capability of ALL_CAPABILITIES) {
			const checkbox = screen.getByRole("checkbox", { name: capability });
			if (DEFAULT_CAPABILITIES.includes(capability)) {
				expect(checkbox).toBeChecked();
			} else {
				expect(checkbox).not.toBeChecked();
			}
		}
		expect(screen.getByRole("button", { name: /mint api key/i })).toBeEnabled();
	});

	test("minting sends the selected capabilities and reveals the key with its grants", async () => {
		const key = "yk_test_minted_key_value";
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === `/api/users/${AGENT_USER_ID}/api-key` && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as { capabilities: string[] };
				return jsonResponse({ key, capabilities: body.capabilities });
			}
			if (!url.startsWith("/api/")) return jsonResponse({});
			throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
		});

		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderCard();

		// Narrow the grant: drop write presence, add data:request.
		await user.click(screen.getByRole("checkbox", { name: "presence:write" }));
		await user.click(screen.getByRole("checkbox", { name: "data:request" }));
		await user.click(screen.getByRole("button", { name: /mint api key/i }));

		// Key is revealed once after minting.
		expect(await screen.findByDisplayValue(key)).toBeInTheDocument();

		const [, mintInit] =
			fetchMock.mock.calls.find(([input]) => String(input) === `/api/users/${AGENT_USER_ID}/api-key`) ?? [];
		expect(mintInit?.method).toBe("POST");
		const expectedCapabilities = [
			"profile:read",
			"contacts:list",
			"contacts:request",
			"chats:list",
			"chats:create",
			"chats:read",
			"chats:send",
			"presence:read",
			"data:request",
		];
		expect(JSON.parse(String(mintInit?.body))).toEqual({ capabilities: expectedCapabilities });

		// The granted capabilities are rendered alongside the key reveal.
		expect(screen.getByText("Granted capabilities")).toBeInTheDocument();
		for (const capability of expectedCapabilities) {
			expect(screen.getByText(capability, { selector: "span" })).toBeInTheDocument();
		}
		expect(screen.queryByText("chats:presence", { selector: "span" })).not.toBeInTheDocument();

		// Agent setup snippet: credential the environment, then teach the assistant the CLI.
		const snippet = screen.getByText(new RegExp(`export YELLO_API_KEY='${key}'`)).closest("pre");
		expect(snippet).toHaveTextContent("yello skill install");
	});

	test("mint button is disabled when no capabilities are selected", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderCard();

		for (const capability of DEFAULT_CAPABILITIES) {
			await user.click(screen.getByRole("checkbox", { name: capability }));
		}

		expect(screen.getByRole("button", { name: /mint api key/i })).toBeDisabled();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
