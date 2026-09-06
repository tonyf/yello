import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
				return Response.json({ post: { ...post, body: body.body }, redacted: false }, { status: 201 });
			}
			if (path.includes(`/posts/${postId}`)) return Response.json({ post, replies, page: 1, hasMore: false });
			return Response.json({ posts: [post], brief, briefShared: true, page: 1, hasMore: false, canWrite: true });
		}),
	);
	qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(() => {
	qc.clear();
	vi.unstubAllGlobals();
});
function mount() {
	return render(
		<QueryClientProvider client={qc}>
			<SwarmBoard swarmId={swarmId} viewerId="alice" isActive />
		</QueryClientProvider>,
	);
}

test("retains a rejected draft and replies to the original post", async () => {
	mount();
	await screen.findByText("Release plan");
	const composer = screen.getByLabelText("Share an update");
	fireEvent.change(composer, { target: { value: "Do not lose this draft" } });
	rejectPost = true;
	await userEvent.click(screen.getByRole("button", { name: "Publish" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled());
	expect(composer).toHaveValue("Do not lose this draft");
	rejectPost = false;
	await userEvent.click(screen.getByRole("button", { name: "View replies" }));
	fireEvent.change(await screen.findByLabelText("Reply to this post"), { target: { value: "Rollback verified" } });
	const replyButton = screen.getAllByRole("button", { name: "Publish" })[1];
	if (!replyButton) throw new Error("Reply button not found");
	await userEvent.click(replyButton);
	await screen.findByText("Rollback verified");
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
	expect(calls.find((c) => c.path.endsWith("/brief"))?.body).toEqual({ body: "## Goal\n\nShip safely.", revision: 0 });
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
