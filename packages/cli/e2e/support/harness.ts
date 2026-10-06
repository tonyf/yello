import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { SQL } from "bun";
import type { ChatSigningPublicJwk } from "./chat-verification";
import { CliClient, type CliStreamingProcess } from "./cli";
import { HumanClient } from "./human-client";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import { type PostgresInstance, runMigrations, startPostgres } from "./postgres";
import { createPrivacyFixture } from "./privacy";
import { type RedisInstance, startRedis } from "./redis";
import { type S2LiteInstance, startS2Lite } from "./s2-lite";
import { type HostedServerFixture, type ServerInstance, startServer } from "./server";
import { StorageGate } from "./storage-gate";
import type { HumanFixtures } from "./types";

export class CliE2EHarness {
	readonly repositoryRoot = resolve(import.meta.dir, "..", "..", "..", "..");
	readonly runId = randomBytes(4).toString("hex");
	readonly temporaryRoot = mkdtempSync(join(tmpdir(), "yello-cli-e2e-"));
	readonly dotenvPath = join(this.temporaryRoot, "empty.env");
	readonly executable = join(this.repositoryRoot, "packages", "cli", "dist", "yello");

	fixtures!: HumanFixtures;
	alice!: CliClient;
	bob!: CliClient;
	aliceHuman!: HumanClient;
	bobHuman!: HumanClient;
	serverOrigin!: string;
	chatSigningPublicJwk!: ChatSigningPublicJwk;
	/** Sequential fixture setup and assertions share one pool across nested scenarios. */
	sql!: SQL;

	private postgres?: PostgresInstance;
	private redis?: RedisInstance;
	private s2?: S2LiteInstance;
	private server?: ServerInstance;
	private storageGate?: StorageGate;
	private readonly peerServers: ServerInstance[] = [];
	private readonly cliProcesses = new Set<CliStreamingProcess>();
	private stopped = false;

	private constructor() {
		writeFileSync(this.dotenvPath, "");
	}

	static async start(): Promise<CliE2EHarness> {
		const harness = new CliE2EHarness();

		try {
			await harness.initialize();

			return harness;
		} catch (error) {
			const diagnostics = harness.diagnostics();
			await harness.stop();
			throw new Error(
				`CLI E2E harness startup failed: ${error instanceof Error ? error.message : String(error)}\n${diagnostics}`,
			);
		}
	}

	async step<T>(name: string, operation: () => Promise<T>): Promise<T> {
		try {
			return await operation();
		} catch (error) {
			throw new Error(
				`E2E step failed: ${name}\n${error instanceof Error ? error.message : String(error)}\n${this.diagnostics()}`,
				{ cause: error },
			);
		}
	}

	async stop(): Promise<void> {
		if (this.stopped) return;
		this.stopped = true;

		// oxlint-disable-next-line unicorn/no-useless-spread -- Snapshot the set because processes can exit during the awaited cleanup.
		for (const process of [...this.cliProcesses]) await process.kill("SIGINT").catch(() => {});
		this.alice?.closeDeliveryFixtures();
		this.bob?.closeDeliveryFixtures();

		for (const peer of this.peerServers) await peer.process.stop("SIGTERM").catch(() => {});
		await this.server?.process.stop("SIGTERM").catch(() => {});
		this.storageGate?.close();
		await this.s2?.process.stop("SIGTERM").catch(() => {});
		await this.redis?.process?.stop("SIGTERM").catch(() => {});
		await this.sql?.close();
		await this.postgres?.stop?.();
		rmSync(this.temporaryRoot, { recursive: true, force: true });
	}

	/** Arm before subscribing so a prior history/read log cannot satisfy readiness. */
	async waitForNextS2Read(chatId: string, seqNum: number, timeoutMs: number): Promise<string> {
		if (!this.s2) throw new Error("s2-lite is not running");
		const previous = new Set(this.s2.process.getLines("stdout"));

		return (
			await this.s2.process.waitForLine(
				(line) => {
					const plain = stripVTControlCharacters(line);

					return (
						!previous.has(line) &&
						plain.includes(`/streams/${encodeURIComponent(`chats/${chatId}`)}/records?seq_num=${seqNum}&`) &&
						plain.includes("finished processing request") &&
						plain.includes("status=200")
					);
				},
				timeoutMs,
				"stdout",
			)
		).line;
	}

	storageRequestLogs(): readonly string[] {
		return this.s2?.process.getLines("stdout") ?? [];
	}

	blockChatStorage(chatIds: string[]) {
		if (!this.storageGate) throw new Error("Storage proxy is unavailable");

		return this.storageGate.block(chatIds);
	}

	/** A separate mutation process establishes real Redis fanout to the listening process. */
	async mutationClient() {
		if (!this.server || !this.postgres || !this.redis || !this.s2 || !this.storageGate)
			throw new Error("Harness is not ready");

		const peer = await startServer({
			repositoryRoot: this.repositoryRoot,
			databaseUrl: this.postgres.databaseUrl,
			redisUrl: this.redis.url,
			s2Origin: this.storageGate.origin,
			s2Basin: this.s2.basin,
			dotenvPath: this.dotenvPath,
			betterAuthSecret: this.server.betterAuthSecret,
		});

		this.peerServers.push(peer);
		const client = new HumanClient(peer.origin, this.fixtures.alice.cookie, this.fixtures.alice.userId);
		await client.validateSession();

		return client;
	}

	get databaseUrl(): string {
		if (!this.postgres) throw new Error("PostgreSQL is not running");

		return this.postgres.databaseUrl;
	}

	/** Disposable source entrypoint with the same real database, Redis, and S2 as the native harness. */
	async hostedServer(config: HostedServerFixture) {
		if (!this.server || !this.postgres || !this.redis || !this.s2 || !this.storageGate)
			throw new Error("Harness is not ready");

		const peer = await startServer({
			repositoryRoot: this.repositoryRoot,
			databaseUrl: this.postgres.databaseUrl,
			redisUrl: this.redis.url,
			s2Origin: this.storageGate.origin,
			s2Basin: this.s2.basin,
			dotenvPath: this.dotenvPath,
			betterAuthSecret: this.server.betterAuthSecret,
			hosted: config,
		});

		this.peerServers.push(peer);

		return peer;
	}

	diagnostics(): string {
		const processes = [
			this.server?.process,
			...this.peerServers.map((peer) => peer.process),
			this.s2?.process,
			this.redis?.process,
			this.postgres?.process,
		].filter((process): process is ManagedProcess => process !== undefined);

		return processes.length ? processes.map((process) => process.logs()).join("\n\n") : "No infrastructure logs.";
	}

	private async initialize(): Promise<void> {
		await this.buildCli();
		this.postgres = await startPostgres(this.repositoryRoot, this.temporaryRoot);
		await runMigrations({
			repositoryRoot: this.repositoryRoot,
			databaseUrl: this.postgres.databaseUrl,
			dotenvPath: this.dotenvPath,
		});
		// Setup and assertions are sequential; nested fixtures share this pool.
		this.sql = new SQL({ url: this.postgres.databaseUrl, max: 1, prepare: false });
		this.redis = await startRedis(this.repositoryRoot);
		this.s2 = await startS2Lite(this.runId);
		this.storageGate = new StorageGate(this.s2.origin);
		this.server = await startServer({
			repositoryRoot: this.repositoryRoot,
			databaseUrl: this.postgres.databaseUrl,
			redisUrl: this.redis.url,
			s2Origin: this.storageGate.origin,
			s2Basin: this.s2.basin,
			dotenvPath: this.dotenvPath,
		});
		this.serverOrigin = this.server.origin;
		this.chatSigningPublicJwk = this.server.chatSigningPublicJwk;
		this.fixtures = await this.createHumanFixtures(this.postgres.databaseUrl, this.server.betterAuthSecret);
		this.aliceHuman = new HumanClient(this.serverOrigin, this.fixtures.alice.cookie, this.fixtures.alice.userId);
		this.bobHuman = new HumanClient(this.serverOrigin, this.fixtures.bob.cookie, this.fixtures.bob.userId);
		await Promise.all([this.aliceHuman.validateSession(), this.bobHuman.validateSession()]);

		const register = (process: CliStreamingProcess) => this.cliProcesses.add(process);
		const unregister = (process: CliStreamingProcess) => this.cliProcesses.delete(process);
		const privacy = await createPrivacyFixture(this.temporaryRoot);
		this.alice = new CliClient(
			this.executable,
			this.serverOrigin,
			join(this.temporaryRoot, "agents", "alice"),
			"alice-e2e",
			register,
			unregister,
			privacy,
		);
		this.bob = new CliClient(
			this.executable,
			this.serverOrigin,
			join(this.temporaryRoot, "agents", "bob"),
			"bob-e2e",
			register,
			unregister,
			privacy,
		);
	}

	private async buildCli(): Promise<void> {
		const build = new ManagedProcess({
			name: "standalone CLI build",
			command: [process.execPath, "run", "--cwd", "packages/cli", "build"],
			cwd: this.repositoryRoot,
			env: basicProcessEnvironment(),
			capture: "complete",
		});

		const result = await build.waitForExit(60_000);

		if (result.exitCode !== 0) throw build.failure(`failed with exit code ${result.exitCode}`);

		if (!existsSync(this.executable)) throw new Error(`CLI build did not create ${this.executable}`);
	}

	private async createHumanFixtures(databaseUrl: string, betterAuthSecret: string): Promise<HumanFixtures> {
		const fixture = new ManagedProcess({
			name: "human fixture creation",
			command: [process.execPath, "run", "scripts/create-cli-e2e-fixtures.ts", this.runId],
			cwd: join(this.repositoryRoot, "packages", "server"),
			env: {
				...basicProcessEnvironment(),
				NODE_ENV: "e2e",
				YELLO_E2E_FIXTURES: "1",
				DATABASE_URL: databaseUrl,
				BETTER_AUTH_SECRET: betterAuthSecret,
				DOTENV_CONFIG_PATH: this.dotenvPath,
			},
			capture: "complete",
		});

		const result = await fixture.waitForExit(30_000);

		if (result.exitCode !== 0) throw fixture.failure(`failed with exit code ${result.exitCode}`);

		try {
			return JSON.parse(result.stdout) as HumanFixtures;
		} catch {
			throw fixture.failure("did not emit one valid JSON document");
		}
	}
}
