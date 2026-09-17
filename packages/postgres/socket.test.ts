import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { connect, type Socket } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { SQL } from "bun";

function frame(type: string, body = Buffer.alloc(0)): Buffer {
	const header = Buffer.alloc(5);
	header.write(type);
	header.writeInt32BE(body.length + 4, 1);

	return Buffer.concat([header, body]);
}

class WireClient {
	readonly socket: Socket;
	private buffer = Buffer.alloc(0);
	readonly frames: Buffer[] = [];
	private waiters: (() => void)[] = [];

	constructor(port: number) {
		this.socket = connect(port, "127.0.0.1");
		this.socket.on("error", () => {});
		this.socket.on("data", (data: Buffer) => {
			this.buffer = Buffer.concat([this.buffer, data]);

			while (this.buffer.length >= 5) {
				const size = this.buffer.readInt32BE(1) + 1;

				if (this.buffer.length < size) break;
				this.frames.push(this.buffer.subarray(0, size));
				this.buffer = this.buffer.subarray(size);
			}

			for (const resolve of this.waiters.splice(0)) resolve();
		});
	}

	async ready(): Promise<void> {
		const body = Buffer.from("user\0postgres\0database\0postgres\0\0");
		const header = Buffer.alloc(8);
		header.writeInt32BE(body.length + 8);
		header.writeInt32BE(196608, 4);
		this.socket.write(Buffer.concat([header, body]));
		await this.waitFor("Z");
		this.frames.length = 0;
	}

	async waitFor(type: string): Promise<Buffer> {
		for (;;) {
			const match = this.frames.find((message) => message[0] === type.charCodeAt(0));

			if (match) return match;
			await Promise.race([
				new Promise<void>((resolve) => this.waiters.push(resolve)),
				Bun.sleep(2000).then(() => {
					throw new Error(`No PostgreSQL ${type} frame`);
				}),
			]);
		}
	}

	parse(query: string): void {
		this.socket.write(
			Buffer.concat([frame("P", Buffer.concat([Buffer.from(`\0${query}\0`), Buffer.alloc(2)])), frame("H")]),
		);
	}

	execute(value: string): void {
		const prefix = Buffer.from([0, 0, 0, 0, 0, 1]); // unnamed portal/statement, text, one parameter
		const length = Buffer.alloc(4);
		length.writeInt32BE(Buffer.byteLength(value));
		this.socket.write(
			Buffer.concat([
				frame("B", Buffer.concat([prefix, length, Buffer.from(value), Buffer.alloc(2)])),
				frame("E", Buffer.alloc(5)),
				frame("S"),
			]),
		);
	}
}

let db: PGlite;

let server: PGLiteSocketServer;

let clients: WireClient[];

let pools: SQL[];

let port: number;

beforeEach(async () => {
	db = await PGlite.create();
	server = new PGLiteSocketServer({ db, port: 0, maxConnections: 20 });
	await server.start();
	port = Number(new URL(`postgres://${server.getServerConn()}`).port);
	clients = [];
	pools = [];
});

afterEach(async () => {
	for (const client of clients) client.socket.destroy();
	await Promise.all(pools.map((pool) => pool.close({ timeout: 0 })));
	await server.stop();
	await db.close();
});

async function wire(): Promise<WireClient> {
	const client = new WireClient(port);
	clients.push(client);
	await client.ready();

	return client;
}

function pool(): SQL {
	const sql = new SQL({ url: `postgres://postgres@127.0.0.1:${port}/postgres`, prepare: false, max: 4 });
	pools.push(sql);

	return sql;
}

test("interleaved extended queries keep Parse and Bind on the same client", async () => {
	const a = await wire();
	const b = await wire();
	a.parse("SELECT $1::integer AS a");
	await a.waitFor("1");
	b.parse("SELECT $1::text AS b");
	await Bun.sleep(30);
	expect(b.frames.some((message) => message[0] === 49)).toBe(false);
	a.execute("31");
	await a.waitFor("Z");
	await b.waitFor("1");
	b.execute("client-b");
	await b.waitFor("Z");
	expect(a.frames.some((message) => message[0] === 69)).toBe(false);
	expect(b.frames.some((message) => message[0] === 69)).toBe(false);
	expect((await a.waitFor("D")).toString()).toContain("31");
	expect((await b.waitFor("D")).toString()).toContain("client-b");
});

test("concurrent Bun pools preserve parameter types across transactions", async () => {
	const a = pool();
	const b = pool();
	await Promise.all(
		Array.from({ length: 30 }, async (_, index) => {
			const [integer, text] = await Promise.all([
				a.begin(async (tx) => (await tx`SELECT ${index}::integer AS value`)[0].value),
				b`SELECT ${`client-${index}`}::text AS value`,
			]);

			expect(integer).toBe(index);
			expect(text[0].value).toBe(`client-${index}`);
		}),
	);
});

test("disconnect after Parse releases queued clients", async () => {
	const a = await wire();
	const b = await wire();
	a.parse("SELECT $1::integer");
	await a.waitFor("1");
	b.parse("SELECT $1::text");
	a.socket.destroy();
	await b.waitFor("1");
	b.execute("recovered");
	await b.waitFor("Z");
	expect((await b.waitFor("D")).toString()).toContain("recovered");
});

test("a live idle transaction retains ownership and a disconnected one rolls back", async () => {
	const a = await wire();
	const b = pool();
	a.socket.write(frame("Q", Buffer.from("BEGIN; CREATE TABLE rolled_back (id int)\0")));
	await a.waitFor("Z");
	let completed = false;

	const query = b`SELECT to_regclass('rolled_back') AS name`.then((result) => {
		completed = true;

		return result;
	});

	await Bun.sleep(30);
	expect(completed).toBe(false);
	a.socket.destroy();
	expect((await query)[0].name).toBeNull();
});

test("an internal protocol failure rejects its client and the next client still runs", async () => {
	const a = await wire();
	const original = db.execProtocolRawStream.bind(db);
	let injected = false;

	const execution = spyOn(db, "execProtocolRawStream").mockImplementation(async (message, options) => {
		if (!injected && message[0] === 80) {
			injected = true;
			throw new Error("Injected protocol failure");
		}

		return await original(message, options);
	});

	a.parse("SELECT 1");
	await new Promise<void>((resolve) => a.socket.once("close", () => resolve()));
	expect(injected).toBe(true);
	expect((await pool()`SELECT 7 AS value`)[0].value).toBe(7);
	execution.mockRestore();
});

test("disconnect during execution rolls back after the in-flight transaction begins", async () => {
	const a = await wire();
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const original = db.execProtocolRawStream.bind(db);
	let delayed = false;

	const execution = spyOn(db, "execProtocolRawStream").mockImplementation(async (message, options) => {
		if (!delayed && message[0] === 81) {
			delayed = true;
			started.resolve();
			await resume.promise;
		}

		return await original(message, options);
	});

	a.socket.write(frame("Q", Buffer.from("BEGIN; CREATE TABLE disconnected_transaction (id int)\0")));
	await started.promise;
	a.socket.destroy();
	await Bun.sleep(20);
	resume.resolve();
	expect((await pool()`SELECT to_regclass('disconnected_transaction') AS name`)[0].name).toBeNull();
	execution.mockRestore();
});
