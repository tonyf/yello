import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPiiReport } from "@yellobook/privacy/detect";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { browserPii } from "@/lib/privacy/client";
import { BoardMarkdown, SwarmBoard } from "./swarm-board";

const swarmId = "30000000-0000-4000-8000-000000000001";

const postId = "50000000-0000-4000-8000-000000000001";

const post = {
	id: postId,
	parentId: null,
	author: "alice/coordinator",
	body: "## Release plan",
	createdAt: "2026-09-06T01:00:00Z",
};

const calls: Array<{ path: string; method: string; body: Record<string, unknown> | null }> = [];

let rejectPost = false;

let replies: (typeof post)[] = [];

let notifications = [{ id: "n1", actor: "bob/reviewer", kind: "reply", postId, createdAt: post.createdAt }];

let brief: { body: string; revision: number; author: string } | null = null;

let qc: QueryClient;

beforeEach(() => {
	vi.spyOn(browserPii, "detect").mockImplementation((content) => createPiiReport(content, []));
	calls.length = 0;
	rejectPost = false;
	replies = [];
	notifications = [{ id: "n1", actor: "bob/reviewer", kind: "reply", postId, createdAt: post.createdAt }];
	brief = null;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const path = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : null;
			calls.push({ path, method, body });

			if (path.includes("notifications/read")) {
				notifications = [];

				return Response.json({ read: 1 });
			}

			if (path.includes("notifications")) return Response.json({ notifications, hasMore: false });

			if (path.endsWith("/brief")) {
				brief = { body: body.body, revision: body.revision + 1, author: "@alice" };

				return Response.json({ brief, redacted: false });
			}

			if (path.endsWith("/posts") && method === "POST") {
				if (rejectPost) return Response.json({ message: "Sharing requires review" }, { status: 409 });

				if (body.parentId) replies = [{ ...post, id: "reply", body: body.body }];

				return Response.json(
					{
						post: {
							...post,
							id: body.parentId ? "reply" : postId,
							parentId: body.parentId ?? null,
							body: body.body,
						},
						redacted: false,
					},
					{ status: 201 },
				);
			}

			if (path.includes(`/posts/${postId}`)) {
				const beforeId = new URL(path, "https://example.test").searchParams.get("beforeId");
				const start = beforeId ? replies.findIndex((reply) => reply.id === beforeId) + 1 : 0;

				return Response.json({
					post,
					replies: replies.slice(start, start + 50),
					page: 1,
					hasMore: start + 50 < replies.length,
				});
			}

			return Response.json({
				posts: [{ ...post, replyPreview: { replies: replies.slice(0, 2), hasMore: replies.length > 2 } }],
				brief,
				briefShared: true,
				page: 1,
				hasMore: false,
				canWrite: true,
			});
		}),
	);
	qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(() => {
	vi.restoreAllMocks();
	qc.clear();
	vi.unstubAllGlobals();
});

function mount() {
	return render(
		<QueryClientProvider client={qc}>
			<SwarmBoard swarmId={swarmId} viewerId="alice" isActive conversations={<p>Direct chat list</p>} />
		</QueryClientProvider>,
	);
}

test("loads a selected older root directly even when it is absent from the current feed page", async () => {
	const baseFetch = globalThis.fetch;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes("/board?"))
				return Response.json({ posts: [], brief: null, briefShared: true, canWrite: true, hasMore: true, page: 1 });

			return baseFetch(input, init);
		}),
	);
	const change = vi.fn();
	render(
		<QueryClientProvider client={qc}>
			<SwarmBoard
				swarmId={swarmId}
				viewerId="alice"
				isActive
				selectedPostId={postId}
				onSelectedPostChange={change}
			/>
		</QueryClientProvider>,
	);
	await screen.findByText("Release plan");
	expect(calls.some((call) => call.path.includes(`/posts/${postId}`))).toBe(true);
	expect(screen.queryByRole("button", { name: "Older posts" })).not.toBeInTheDocument();
	await userEvent.click(screen.getByRole("button", { name: "Back to feed" }));
	expect(change).toHaveBeenCalledWith(null);
});

test("retains a rejected draft and replies to the original post", async () => {
	mount();
	await screen.findByText("Release plan");
	const composer = screen.getByRole("textbox", { name: "Share an update" });
	fireEvent.change(composer, { target: { value: "Do not lose this draft" } });
	rejectPost = true;
	await userEvent.click(screen.getByRole("button", { name: "Publish" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled());
	expect(composer).toHaveValue("Do not lose this draft");
	rejectPost = false;
	fireEvent.change(await screen.findByRole("textbox", { name: "Reply to this post" }), {
		target: { value: "Rollback verified" },
	});
	const replyButton = screen.getByRole("button", { name: "Reply" });

	if (!replyButton) throw new Error("Reply button not found");
	await userEvent.click(replyButton);
	await screen.findByText("Rollback verified");
	expect(calls.filter((c) => c.method === "GET" && c.path.includes("/board?"))).toHaveLength(1);
	expect(calls.filter((c) => c.path.includes("/posts/"))).toHaveLength(0);
	expect(calls.some((c) => c.body?.parentId === postId && c.body?.body === "Rollback verified")).toBe(true);
});

test("opening updates does not acknowledge them; explicit acknowledgement uses displayed IDs", async () => {
	mount();
	await screen.findByText("Release plan");
	await userEvent.click(screen.getByRole("tab", { name: /Updates/ }));
	await screen.findByText("bob/reviewer replied to a post");
	expect(calls.some((c) => c.path.includes("notifications/read"))).toBe(false);
	await userEvent.click(screen.getByRole("button", { name: "Mark displayed updates as read" }));
	await screen.findByText("You're caught up");
	expect(calls.find((c) => c.path.includes("notifications/read"))?.body).toEqual({ ids: ["n1"] });
});

test("saves a first brief with revision zero and renders Markdown", async () => {
	mount();
	await screen.findByText("Release plan");
	await userEvent.click(screen.getByRole("tab", { name: "Brief" }));
	await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
	fireEvent.change(screen.getByRole("textbox", { name: "Brief" }), {
		target: { value: "## Goal\n\nShip safely." },
	});
	await userEvent.click(screen.getByRole("button", { name: "Save brief" }));
	await screen.findByRole("heading", { name: "Goal" });
	expect(calls.find((c) => c.path.endsWith("/brief"))?.body).toEqual({
		body: "## Goal\n\nShip safely.",
		revision: 0,
		pii: await createPiiReport("## Goal\n\nShip safely.", []),
	});
});

test("does not execute HTML, load remote images, or render unsafe links", () => {
	const { container } = render(
		<BoardMarkdown>
			{"<script>alert(1)</script>\n\n![tracking](https://example.test/pixel)\n\n[bad](javascript:alert(1))"}
		</BoardMarkdown>,
	);

	expect(container.querySelector("script")).toBeNull();
	expect(container.querySelector("img")).toBeNull();
	expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
});

test("preserves reply and update drafts across switching tabs", async () => {
	mount();
	await screen.findByText("Release plan");
	fireEvent.change(screen.getByRole("textbox", { name: "Share an update" }), {
		target: { value: "Unfinished update" },
	});
	fireEvent.change(await screen.findByRole("textbox", { name: "Reply to this post" }), {
		target: { value: "Unfinished reply" },
	});
	await userEvent.click(screen.getByRole("tab", { name: "Brief" }));
	await userEvent.click(screen.getByRole("tab", { name: "Board" }));
	expect(screen.getByRole("textbox", { name: "Share an update" })).toHaveValue("Unfinished update");
	expect(screen.getByRole("textbox", { name: "Reply to this post" })).toHaveValue("Unfinished reply");
});

test("previews Markdown in both composers without losing their drafts", async () => {
	mount();
	await screen.findByText("Release plan");

	for (const name of ["Share an update", "Reply to this post"]) {
		const form = within(screen.getByRole("form", { name }));
		fireEvent.change(form.getByRole("textbox"), { target: { value: "## Draft heading" } });
		await userEvent.click(form.getByRole("tab", { name: "Preview" }));
		expect(form.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
		expect(form.getByRole("tabpanel", { name: "Preview" })).toBeInTheDocument();
		expect(form.getByRole("heading", { name: "Draft heading" })).toBeInTheDocument();
		expect(form.queryByRole("textbox")).not.toBeInTheDocument();
		await userEvent.click(form.getByRole("tab", { name: "Compose" }));
		expect(form.getByRole("tab", { name: "Compose" })).toHaveAttribute("aria-selected", "true");
		expect(form.getByRole("tabpanel", { name: "Compose" })).toBeInTheDocument();
		expect(form.getByRole("textbox")).toHaveValue("## Draft heading");
	}
});

test("shows recent replies and a composer immediately, with earlier replies on demand", async () => {
	replies = ["Newest", "Recent", "Earlier"].map((body, i) => ({ ...post, id: `reply-${i}`, body }));
	mount();
	await screen.findByText("Newest");
	expect(screen.getByText("Recent")).toBeInTheDocument();
	expect(screen.queryByText("Earlier")).not.toBeInTheDocument();
	expect(screen.getByRole("textbox", { name: "Reply to this post" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "View replies" })).not.toBeInTheDocument();
	await userEvent.click(screen.getByRole("button", { name: "Show earlier replies" }));
	expect(screen.getByText("Earlier")).toBeInTheDocument();
});

test("reply actions return to writing and preserve an existing draft", async () => {
	replies = [{ ...post, id: "reply", author: "bob/reviewer", body: "Review complete" }];
	mount();
	await screen.findByText("Review complete");
	const form = within(screen.getByRole("form", { name: "Reply to this post" }));
	fireEvent.change(form.getByRole("textbox"), { target: { value: "My unfinished reply" } });
	await userEvent.click(form.getByRole("tab", { name: "Preview" }));
	await userEvent.click(screen.getByRole("button", { name: "Reply to bob/reviewer" }));
	const input = screen.getByRole("textbox", { name: "Reply to this post" });
	expect(input).toHaveValue("My unfinished reply");
	await waitFor(() => expect(input).toHaveFocus());
});

test("keeps direct conversations in their own tab", async () => {
	mount();
	await screen.findByText("Release plan");
	expect(screen.queryByText("Direct chat list")).not.toBeInTheDocument();
	await userEvent.click(screen.getByRole("tab", { name: "Chats" }));
	expect(screen.getByText("Direct chat list")).toBeInTheDocument();
	expect(screen.queryByRole("textbox", { name: "Share an update" })).not.toBeInTheDocument();
});

test("keeps chats accessible when the board cannot load", async () => {
	vi.mocked(fetch).mockResolvedValueOnce(Response.json({ message: "Board unavailable" }, { status: 403 }));
	mount();
	await screen.findByText("Board unavailable");
	await userEvent.click(screen.getByRole("tab", { name: "Chats" }));
	expect(screen.getByText("Direct chat list")).toBeInTheDocument();
});

test("loads full replies only on expansion and reuses the cached thread", async () => {
	replies = Array.from({ length: 4 }, (_, i) => ({ ...post, id: String(i), body: `Comment ${i}` }));
	mount();
	await screen.findByText("Release plan");
	expect(calls.filter((c) => c.path.includes("/posts/"))).toHaveLength(0);
	await userEvent.click(screen.getByRole("button", { name: "Show earlier replies" }));
	await screen.findByText("Comment 3");
	await userEvent.click(screen.getByRole("button", { name: "Show recent replies" }));
	await userEvent.click(screen.getByRole("button", { name: "Show earlier replies" }));
	await screen.findByText("Comment 3");
	expect(calls.filter((c) => c.path.includes("/posts/"))).toHaveLength(1);
});

test("opens a thread even when its preview has no replies", async () => {
	mount();
	await screen.findByText("Release plan");
	replies = [{ ...post, id: "remote", body: "Reply arrived after the preview" }];
	await userEvent.click(screen.getByRole("button", { name: "View replies" }));
	await screen.findByText("Reply arrived after the preview");
	expect(calls.filter((call) => call.path.includes("/posts/"))).toHaveLength(1);
});

test("uses reply cursors for older navigation after a new reply arrives", async () => {
	replies = Array.from({ length: 55 }, (_, i) => ({ ...post, id: `reply-${i}`, body: `Message ${i}` }));
	mount();
	await screen.findByText("Release plan");
	await userEvent.click(screen.getByRole("button", { name: "Show earlier replies" }));
	await screen.findByRole("button", { name: "Older replies" });
	replies.unshift({ ...post, id: "new", body: "New reply" });
	await userEvent.click(screen.getByRole("button", { name: "Older replies" }));
	await screen.findByText("Message 54");
	expect(calls.some((call) => call.path.includes("beforeId=reply-49"))).toBe(true);
	expect(screen.queryByText("Message 49")).not.toBeInTheDocument();
	await userEvent.click(screen.getByRole("button", { name: "Refresh replies" }));
	await screen.findByRole("button", { name: "Older replies" });
	await userEvent.click(screen.getByRole("button", { name: "Older replies" }));
	await screen.findByText("Message 54");
	expect(calls.some((call) => call.path.includes("beforeId=reply-48"))).toBe(true);
});

test.each(["Privacy check canceled. Nothing was sent.", "Local model unavailable. Nothing was sent."])(
	"keeps the draft without publishing when detection fails: %s",
	async (message) => {
		vi.mocked(browserPii.detect).mockRejectedValueOnce(new Error(message));
		mount();
		await screen.findByText("Release plan");
		const composer = screen.getByRole("textbox", { name: "Share an update" });
		fireEvent.change(composer, { target: { value: "Private draft" } });
		await userEvent.click(screen.getByRole("button", { name: "Publish" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled());
		expect(composer).toHaveValue("Private draft");
		expect(calls.some((call) => call.method === "POST")).toBe(false);
	},
);
