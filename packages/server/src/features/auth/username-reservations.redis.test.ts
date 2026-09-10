import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	redis: null as unknown,
	taken: false,
	auth: vi.fn(),
	findClaim: vi.fn(),
	session: vi.fn(),
}));

vi.mock("@server/infra/redis", () => ({ getRedisClient: () => mocks.redis }));

vi.mock("@server/db", () => ({
	db: {
		query: { user: { findFirst: mocks.findClaim } },
		select: () => ({
			from: () => ({ where: () => ({ limit: async () => (mocks.taken ? [{ id: "taken" }] : []) }) }),
		}),
	},
}));

vi.mock("@server/features/auth/auth", () => ({
	auth: { handler: (request: Request) => mocks.auth(request), api: { getSession: mocks.session } },
}));

import routes from "@server/api/username-reservations";
import { guardUsernameClaim, handleAuthRequest } from "./auth-handler";
import { currentReservation, reserveUsername, usernameAvailable, withUsernameClaim } from "./username-reservations";

const hasRedis = spawnSync("redis-server", ["--version"]).status === 0;

describe.skipIf(!hasRedis)("username reservations with real Redis", () => {
	let server: ChildProcess;
	let directory: string;
	let socket: string;

	function send(command: string, args: string[] = []) {
		return JSON.parse(
			execFileSync("redis-cli", ["-s", socket, "--json", command, ...args], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
			}),
		);
	}

	beforeAll(async () => {
		directory = mkdtempSync(join(tmpdir(), "yello-reserve-"));
		socket = join(directory, "redis.sock");
		server = spawn("redis-server", ["--port", "0", "--unixsocket", socket, "--save", "", "--appendonly", "no"], {
			stdio: "ignore",
		});

		for (let i = 0; i < 100; i++) {
			try {
				if (send("PING") === "PONG") break;
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
		}

		mocks.redis = {
			send: async (command: string, args: string[]) => send(command, args),
			get: async (key: string) => send("GET", [key]),
			del: async (key: string) => send("DEL", [key]),
		};
	});
	afterAll(() => {
		server?.kill();
		rmSync(directory, { recursive: true, force: true });
	});
	beforeEach(() => {
		send("FLUSHDB");
		mocks.taken = false;
		mocks.auth.mockReset();
		mocks.session.mockReset();
		mocks.findClaim.mockReset();
		mocks.findClaim.mockResolvedValue({ id: "new" });
		mocks.auth.mockResolvedValue(Response.json({ user: { id: "new" } }));
	});

	test("only one concurrent reservation wins and both keys expire after five minutes", async () => {
		const results = await Promise.allSettled([reserveUsername("tonyf", "alice"), reserveUsername("tonyf", "bob")]);
		expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(await usernameAvailable("tonyf")).toBe(false);
		expect(send("TTL", ["username-reservation:handle:tonyf"])).toBeGreaterThan(298);
		expect(send("TTL", ["username-reservation:handle:tonyf"])).toBeLessThanOrEqual(300);
	});
	test("reservation endpoints and ordinary claims use the same normalized handle", async () => {
		const response = await routes.request("https://yello.test/", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ username: "Foo--Bar" }),
		});

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({ username: "foo-bar" });
		expect(send("GET", ["username-reservation:handle:foo--bar"])).toBeNull();
		expect(send("GET", ["username-reservation:handle:foo-bar"])).not.toBeNull();
		const available = await routes.request("https://yello.test/availability?username=foo--bar");
		expect(await available.json()).toMatchObject({ username: "foo-bar", available: false });
		await expect(reserveUsername("foo--bar", "competitor")).rejects.toMatchObject({ status: 409 });
		await expect(
			guardUsernameClaim(
				new Request("https://yello.test/api/auth/sign-up/email", {
					method: "POST",
					body: JSON.stringify({ username: "foo-bar" }),
				}),
				mocks.auth,
			),
		).rejects.toMatchObject({ status: 409 });

		const signup = await routes.request("https://yello.test/signup", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "",
			},
			body: JSON.stringify({ name: "Test", email: "test@example.com", password: "long-password" }),
		});

		expect(signup.status).toBe(200);
		expect(await mocks.auth.mock.calls[0][0].json()).toMatchObject({ username: "foo-bar" });
	});

	test("the real auth availability endpoint checks reservations and preserves validation", async () => {
		const { betterAuth } = await import("better-auth");
		const { memoryAdapter } = await import("better-auth/adapters/memory");
		const { username } = await import("better-auth/plugins");
		const { usernamePluginOptions } = await import("@server/protocol/username");

		const realAuth = betterAuth({
			baseURL: "https://yello.test",
			secret: "reservation-regression-test-secret-123456789",
			database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
			plugins: [username(usernamePluginOptions)],
		});

		const check = (handle: string) =>
			guardUsernameClaim(
				new Request("https://yello.test/api/auth/is-username-available", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ username: handle }),
				}),
				(request) => realAuth.handler(request),
			);

		await reserveUsername("foo-bar", "owner");
		expect(await (await check("Foo--Bar")).json()).toEqual({ available: false });
		expect(await (await check("free-name")).json()).toEqual({ available: true });
		expect((await check("!invalid")).status).toBe(422);
		mocks.taken = true;
		expect(await (await check("org-name")).json()).toEqual({ available: false });
	});

	test("a second tab cannot replace an in-flight reservation's ownership cookie", async () => {
		const reservation = await reserveUsername("first-name", "owner");
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<Response>();

		const claim = withUsernameClaim(
			"first-name",
			() => {
				started.resolve();

				return finish.promise;
			},
			"owner",
		);

		await started.promise;

		try {
			expect(await currentReservation("owner")).toEqual(reservation);

			const response = await routes.request("https://yello.test/", {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: "yello_username_reservation=owner" },
				body: JSON.stringify({ username: "second-name" }),
			});

			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({ code: "ACTIVE_RESERVATION" });
			expect(response.headers.get("Set-Cookie")).toBeNull();
			expect(send("GET", ["username-reservation:handle:second-name"])).toBeNull();
			await expect(withUsernameClaim("first-name", mocks.auth, "owner")).rejects.toMatchObject({ status: 409 });
		} finally {
			finish.resolve(Response.json({ error: "Try again" }, { status: 400 }));
			await claim;
		}

		expect(await currentReservation("owner")).toEqual(reservation);
		expect(send("PEXPIRETIME", ["username-reservation:handle:first-name"])).toBe(reservation.expiresAt);
	});

	test("organization availability checks reservations while preserving auth errors", async () => {
		await reserveUsername("foo-bar", "owner");

		const check = (slug: string) =>
			guardUsernameClaim(
				new Request("https://yello.test/api/auth/organization/check-slug", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ slug }),
				}),
				mocks.auth,
			);

		mocks.auth.mockImplementation(async () => Response.json({ status: true }));
		expect(await (await check("foo-bar")).json()).toEqual({ status: false });
		expect(await (await check("free-org")).json()).toEqual({ status: true });
		const unauthorized = Response.json({ message: "Unauthorized" }, { status: 401 });
		mocks.auth.mockResolvedValue(unauthorized);
		expect(await check("foo-bar")).toBe(unauthorized);
	});

	test("taken names cannot be reserved and leave no locks behind", async () => {
		mocks.taken = true;
		await expect(reserveUsername("tonyf", "alice")).rejects.toMatchObject({ status: 409 });
		expect(send("DBSIZE")).toBe(0);
	});
	test("normal signup and organization claims respect reservations", async () => {
		await reserveUsername("tonyf", "alice");

		for (const [path, body] of [
			["sign-up/email", { username: "TonyF" }],
			["sign-up/email", { displayUsername: "TonyF" }],
			["update-user", { username: "tonyf" }],
			["organization/create", { slug: "tonyf" }],
			["organization/update", { data: { slug: "tonyf" } }],
		] as const) {
			await expect(
				guardUsernameClaim(
					new Request(`https://yello.test/api/auth/${path}`, { method: "POST", body: JSON.stringify(body) }),
					mocks.auth,
				),
			).rejects.toMatchObject({ status: 409 });
		}

		expect(mocks.auth).not.toHaveBeenCalled();
	});
	test("form signup uses the same reservation guard as the real auth parser", async () => {
		const { betterAuth } = await import("better-auth");
		const { memoryAdapter } = await import("better-auth/adapters/memory");
		const { username } = await import("better-auth/plugins");
		const { usernamePluginOptions } = await import("@server/protocol/username");
		const database = { user: [], session: [], account: [], verification: [] };

		const realAuth = betterAuth({
			baseURL: "https://yello.test",
			secret: "reservation-regression-test-secret-123456789",
			database: memoryAdapter(database),
			emailAndPassword: { enabled: true },
			plugins: [username(usernamePluginOptions)],
		});

		const request = (handle: string, field = "username") =>
			new Request("https://yello.test/api/auth/sign-up/email", {
				method: "POST",
				headers: { Origin: "https://yello.test" },
				body: new URLSearchParams({
					name: "Test",
					email: `${handle}@example.com`,
					password: "long-password-123",
					[field]: handle,
				}),
			});

		await reserveUsername("reserved", "owner");

		for (const field of ["username", "displayUsername"]) {
			await expect(guardUsernameClaim(request("reserved", field), (r) => realAuth.handler(r))).rejects.toMatchObject(
				{ status: 409 },
			);
		}

		expect(database.user).toHaveLength(0);
		const response = await guardUsernameClaim(request("available"), (r) => realAuth.handler(r));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ user: { username: "available" } });
		expect(database.user).toHaveLength(1);
		expect(await currentReservation("owner")).not.toBeNull();
	});

	test("duplicate form fields cannot hide the username auth will use", async () => {
		await reserveUsername("reserved", "owner");

		const body = new URLSearchParams([
			["username", "available"],
			["username", "reserved"],
		]);

		await expect(
			guardUsernameClaim(
				new Request("https://yello.test/api/auth/sign-up/email", { method: "POST", body }),
				mocks.auth,
			),
		).rejects.toMatchObject({ status: 409 });
		expect(mocks.auth).not.toHaveBeenCalled();
	});

	test("a different requested name is rejected while the original reservation stays valid", async () => {
		const reservation = await reserveUsername("alice", "owner");

		const post = (username: string) =>
			routes.request("/", {
				method: "POST",
				headers: { Cookie: "yello_username_reservation=owner", "Content-Type": "application/json" },
				body: JSON.stringify({ username }),
			});

		const response = await post("bob");
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			code: "ACTIVE_RESERVATION",
			error: expect.stringContaining("@alice"),
		});
		expect(await currentReservation("owner")).toEqual(reservation);
		expect(await usernameAvailable("bob")).toBe(true);
		const repeat = await post("alice");
		expect(repeat.status).toBe(200);
		expect(await repeat.json()).toMatchObject(reservation);
	});

	test("admin creation protects data.username even when a decoy field is supplied", async () => {
		await reserveUsername("reserved", "owner");
		await expect(
			guardUsernameClaim(
				new Request("https://yello.test/api/auth/admin/create-user", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ username: "decoy", data: { username: "reserved" } }),
				}),
				mocks.auth,
			),
		).rejects.toMatchObject({ status: 409 });
		expect(mocks.auth).not.toHaveBeenCalled();
		expect(await usernameAvailable("decoy")).toBe(true);
	});

	test("synthetic duplicate-email success preserves the original reservation TTL", async () => {
		const { betterAuth } = await import("better-auth");
		const { memoryAdapter } = await import("better-auth/adapters/memory");
		const { username } = await import("better-auth/plugins");
		const { usernamePluginOptions } = await import("@server/protocol/username");
		const database = { user: [] as { id: string; username: string }[], session: [], account: [], verification: [] };

		const realAuth = betterAuth({
			baseURL: "https://yello.test",
			secret: "reservation-regression-test-secret-123456789",
			database: memoryAdapter(database),
			emailAndPassword: { enabled: true, requireEmailVerification: true },
			plugins: [username(usernamePluginOptions)],
		});

		const signup = (handle: string, email: string) =>
			realAuth.handler(
				new Request("https://yello.test/api/auth/sign-up/email", {
					method: "POST",
					headers: { "Content-Type": "application/json", Origin: "https://yello.test" },
					body: JSON.stringify({ name: "Test", email, password: "long-password-123", username: handle }),
				}),
			);

		mocks.findClaim.mockImplementation(async ({ where }) =>
			database.user.find((user) => user.id === where.id.eq && user.username === where.username.eq),
		);
		expect((await signup("original", "existing@example.com")).status).toBe(200);
		const reservation = await reserveUsername("reserved", "owner");
		const response = await withUsernameClaim("reserved", () => signup("reserved", "existing@example.com"), "owner");
		expect(response.status).toBe(200);
		const synthetic = await response.json();
		expect(synthetic.user.username).toBe("reserved");
		expect(database.user.map((user) => user.username)).toEqual(["original"]);
		expect(mocks.findClaim).toHaveBeenCalledWith({
			where: { id: { eq: synthetic.user.id }, username: { eq: "reserved" } },
			columns: { id: true },
		});
		expect(await currentReservation("owner")).toEqual(reservation);
		const beforeTtlRead = Date.now();
		expect(send("PTTL", ["username-reservation:handle:reserved"])).toBeLessThanOrEqual(
			reservation.expiresAt - beforeTtlRead,
		);
		expect(await usernameAvailable("reserved")).toBe(false);
		const created = await withUsernameClaim("reserved", () => signup("reserved", "new@example.com"), "owner");
		expect(created.status).toBe(200);
		expect(database.user.map((user) => user.username)).toContain("reserved");
		expect(await currentReservation("owner")).toBeNull();
	});

	test("authenticated reservation owners can update their username; other holders cannot", async () => {
		await reserveUsername("tonyf", "owner");

		const request = () =>
			new Request("https://yello.test/api/auth/update-user", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ username: "tonyf" }),
			});

		await expect(
			guardUsernameClaim(request(), mocks.auth, { token: "stranger", userId: "other" }),
		).rejects.toMatchObject({ status: 409 });
		mocks.auth.mockResolvedValue(Response.json({ status: true }));
		const result = await guardUsernameClaim(request(), mocks.auth, { token: "owner", userId: "existing" });
		expect(result.status).toBe(200);
		expect(mocks.findClaim).toHaveBeenCalledWith({
			where: { id: { eq: "existing" }, username: { eq: "tonyf" } },
			columns: { id: true },
		});
		expect(await currentReservation("owner")).toBeNull();
	});

	test.each(["signup", "update"])(
		"%s verification outages preserve the auth response and reservation expiry",
		async (kind) => {
			const reservation = await reserveUsername("tonyf", "owner");
			const tokenExpiry = send("PEXPIRETIME", ["username-reservation:token:owner"]);
			const body = kind === "signup" ? { user: { id: "new" } } : { status: true };
			const response = Response.json(body, { headers: { "Set-Cookie": "session=committed; HttpOnly" } });
			mocks.findClaim.mockRejectedValue(new Error("Database unavailable"));
			const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

			try {
				const result = await withUsernameClaim(
					"tonyf",
					async () => response,
					"owner",
					kind === "update" ? "existing" : undefined,
				);

				expect(result).toBe(response);
				expect(result.status).toBe(200);
				expect(result.headers.get("Set-Cookie")).toBe("session=committed; HttpOnly");
				expect(await result.json()).toEqual(body);
				expect(mocks.findClaim).toHaveBeenCalledOnce();
				expect(await currentReservation("owner")).toEqual(reservation);
				expect(send("PEXPIRETIME", ["username-reservation:handle:tonyf"])).toBe(reservation.expiresAt);
				expect(send("PEXPIRETIME", ["username-reservation:token:owner"])).toBe(tokenExpiry);
			} finally {
				warning.mockRestore();
			}
		},
	);

	test.each([false, true])("unexpected auth errors clean up claims (reserved: %s)", async (reserved) => {
		const reservation = reserved ? await reserveUsername("tonyf", "owner") : null;
		const failure = new Error("Unexpected auth failure");
		await expect(
			withUsernameClaim(
				"tonyf",
				async () => {
					throw failure;
				},
				reserved ? "owner" : undefined,
			),
		).rejects.toBe(failure);

		if (reservation) {
			expect(await currentReservation("owner")).toEqual(reservation);
			expect(send("PEXPIRETIME", ["username-reservation:handle:tonyf"])).toBe(reservation.expiresAt);
		} else {
			expect(send("DBSIZE")).toBe(0);
		}
	});

	test("the auth entry point verifies session ownership and returns claim conflicts as JSON", async () => {
		await reserveUsername("tonyf", "owner");

		const request = () =>
			new Request("https://yello.test/api/auth/update-user", {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: "yello_username_reservation=owner" },
				body: JSON.stringify({ username: "tonyf" }),
			});

		mocks.session.mockResolvedValue(null);
		const denied = await handleAuthRequest(request());
		expect(denied.status).toBe(409);
		expect(await denied.json()).toMatchObject({ message: expect.stringContaining("reserved") });
		expect(mocks.auth).not.toHaveBeenCalled();

		mocks.session.mockResolvedValue({ user: { id: "existing" } });
		const response = Response.json({ status: true }, { headers: { "Set-Cookie": "session=existing" } });
		mocks.auth.mockResolvedValue(response);
		expect(await handleAuthRequest(request())).toBe(response);
		expect(mocks.findClaim).toHaveBeenCalledWith({
			where: { id: { eq: "existing" }, username: { eq: "tonyf" } },
			columns: { id: true },
		});
		expect(await currentReservation("owner")).toBeNull();
	});

	test("cleanup outages preserve committed responses and their cookies", async () => {
		const redis = mocks.redis as {
			send: (command: string, args: string[]) => Promise<unknown>;
			del: (key: string) => Promise<unknown>;
		};

		const originalSend = redis.send;
		const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

		try {
			const expected = new Response("created", { status: 201, headers: { "Set-Cookie": "session=example" } });

			const response = await withUsernameClaim("tonyf", async () => {
				redis.send = async () => {
					throw new Error("Redis unavailable");
				};

				return expected;
			});

			expect(response).toBe(expected);
			expect(response.headers.get("set-cookie")).toBe("session=example");
			expect(warning).toHaveBeenCalled();
			expect(send("TTL", ["username-reservation:handle:tonyf"])).toBeGreaterThan(0);
		} finally {
			redis.send = originalSend;
			warning.mockRestore();
		}
	});

	test("a normal claim blocks reservations until its database write completes", async () => {
		await withUsernameClaim("tonyf", async () => {
			await expect(reserveUsername("tonyf", "alice")).rejects.toMatchObject({ status: 409 });
			mocks.taken = true;

			return Response.json({ ok: true });
		});
		expect(await usernameAvailable("tonyf")).toBe(false);
	});
	test("only the owner can claim, and failed signup preserves the original deadline", async () => {
		const reservation = await reserveUsername("tonyf", "alice");
		await expect(withUsernameClaim("tonyf", mocks.auth, "bob")).rejects.toMatchObject({ status: 410 });
		await withUsernameClaim("tonyf", async () => Response.json({ error: "invalid email" }, { status: 400 }), "alice");
		expect(await currentReservation("alice")).toEqual(reservation);
		await withUsernameClaim("tonyf", mocks.auth, "alice");
		expect(await currentReservation("alice")).toBeNull();
		expect(send("DBSIZE")).toBe(0);
	});
	test("expired tokens cannot claim a new owner's reservation", async () => {
		await reserveUsername("tonyf", "alice");
		send("PEXPIRE", ["username-reservation:handle:tonyf", "1"]);
		send("PEXPIRE", ["username-reservation:token:alice", "1"]);
		await new Promise((resolve) => setTimeout(resolve, 10));
		await reserveUsername("tonyf", "bob");
		await expect(withUsernameClaim("tonyf", mocks.auth, "alice")).rejects.toMatchObject({ status: 410 });
		expect(await currentReservation("bob")).not.toBeNull();
	});
	test("public endpoints validate input, set a private cookie, and bind signup to its reserved name", async () => {
		expect((await routes.request("/availability?username=-bad")).status).toBe(400);

		const response = await routes.request("/", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ username: "TonyF" }),
		});

		expect(response.status).toBe(201);
		const cookie = response.headers.get("set-cookie") as string;
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("Max-Age=300");

		const result = await routes.request("/signup", {
			method: "POST",
			headers: { Cookie: cookie.split(";")[0], "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Tony Francis",
				email: "tony@example.com",
				password: "longpassword",
				username: "someoneelse",
			}),
		});

		expect(result.status).toBe(200);
		expect(await mocks.auth.mock.calls[0][0].json()).toMatchObject({ name: "Tony Francis", username: "tonyf" });
	});
	test("reservation errors are JSON and never reach signup", async () => {
		await reserveUsername("tonyf", "alice");
		const response = await routes.request("/", { method: "POST", body: JSON.stringify({ username: "tonyf" }) });
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: expect.stringContaining("no longer available") });
		expect(mocks.auth).not.toHaveBeenCalled();
	});
	test("Redis failure fails closed instead of allowing an unprotected claim", async () => {
		const redis = mocks.redis;

		try {
			mocks.redis = null;
			await expect(withUsernameClaim("tonyf", mocks.auth)).rejects.toMatchObject({ status: 503 });
			const response = await routes.request("/availability?username=tonyf");
			expect(response.status).toBe(503);
			expect(await response.json()).toMatchObject({ error: expect.stringContaining("temporarily unavailable") });
			expect(mocks.auth).not.toHaveBeenCalled();
		} finally {
			mocks.redis = redis;
		}
	});

	test("missing reservations and cross-origin requests are rejected", async () => {
		expect((await routes.request("/current")).status).toBe(410);
		expect(
			(
				await routes.request("/", {
					method: "POST",
					headers: { Origin: "https://evil.example" },
					body: JSON.stringify({ username: "tonyf" }),
				})
			).status,
		).toBe(403);
	});
});
