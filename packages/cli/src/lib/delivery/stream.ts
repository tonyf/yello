import { randomBytes } from "node:crypto";
import { cliCommand } from "@/lib/current-cli";
import { CliError } from "@/lib/json-output";
import { EVENT_INSTRUCTIONS } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { NativeCallOptions, NativePresentation, PresentationResult } from "./offer";

export const STREAM_PROTOCOL = "yello.delivery.v1";

const TICKET_PROTOCOL_PREFIX = "yello.ticket.";

const TICKET_TTL_MS = 600000;

/** The host suppresses noisy monitors, and every frame becomes a message in the user's conversation. */
const BATCH_FRAMES_PER_WINDOW = 6;

const BATCH_WINDOW_MS = 60000;

const MESSAGE_CHARS = 600;

const FRAME_BYTES = 4096;

export type StreamContext = {
	handle: string;
	selection: string;
	/** Batches presented or sealed and still waiting for acknowledgment. */
	pending: number;
	peerHandle(peerId: string): string | null;
};

type Session = { ticket: string | null };

type Client = { socket: Bun.ServerWebSocket<Session>; generation: string; since: string };

/** Subprotocol names carry the ticket because the Monitor tool sends no headers, cookies, or query construction. */
function offeredTicket(request: Request) {
	const offered = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((value) => value.trim());

	if (!offered.includes(STREAM_PROTOCOL)) return undefined;
	const ticket = offered.find((value) => value.startsWith(TICKET_PROTOCOL_PREFIX));

	return { ticket: ticket ? ticket.slice(TICKET_PROTOCOL_PREFIX.length) : null };
}

function line(value: string) {
	return value.replaceAll(/\r?\n/g, " | ");
}

/** One entry per line, dropping trailing entries until the frame fits the Monitor's line budget. */
function fitFrame(header: string, entries: string[], ack: string, noun: string) {
	let omitted = 0;

	const render = () =>
		[header, ...entries, ...(omitted ? [`… (+${omitted} ${noun} omitted, read_batch for full text)`] : []), ack].join(
			"\n",
		);

	let frame = render();

	while (Buffer.byteLength(frame) > FRAME_BYTES && entries.length) {
		entries.pop();
		omitted++;
		frame = render();
	}

	return frame;
}

function clip(prefix: string, value: string) {
	const text = line(value);

	return text.length > MESSAGE_CHARS
		? `${prefix}${text.slice(0, MESSAGE_CHARS)}… (+${text.length - MESSAGE_CHARS} chars, read_batch for full text)`
		: `${prefix}${text}`;
}

/** A loopback WebSocket the Claude Code Monitor tool subscribes to. One socket per connector, one owner at a time. */
export class DeliveryStream {
	private server?: Bun.Server<Session>;
	private client?: Client;
	private readonly tickets = new Map<string, number>();
	private readonly listeners = new Set<() => void>();
	private readonly frames: number[] = [];
	private nextDigestAt = 0;
	constructor(
		private readonly context: () => StreamContext,
		private readonly now: () => number = Date.now,
	) {}

	listen() {
		if (this.server) return;
		this.server = Bun.serve<Session>({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (request, server) => {
				if (new URL(request.url).pathname !== "/stream") return new Response(null, { status: 404 });
				const data = offeredTicket(request);

				if (!data) return new Response(null, { status: 426 });

				return server.upgrade(request, { data, headers: { "sec-websocket-protocol": STREAM_PROTOCOL } })
					? undefined
					: new Response(null, { status: 400 });
			},
			websocket: {
				sendPings: true,
				idleTimeout: 120,
				open: (socket) => this.open(socket),
				message: () => {},
				close: (socket) => {
					if (this.client?.socket !== socket) return;
					this.client = undefined;
					this.changed();
				},
			},
		});
	}

	get attached() {
		return this.client !== undefined;
	}

	get listening() {
		return this.server !== undefined;
	}

	onAttachmentChange(changed: () => void) {
		this.listeners.add(changed);

		return () => {
			this.listeners.delete(changed);
		};
	}

	private changed() {
		for (const changed of this.listeners) changed();
	}

	/** Single use, ten minutes, and gone whenever the connector's authority rotates. The agent mints and connects in one turn. */
	ticket() {
		if (!this.server) throw new CliError("The Yello stream is not listening.", "stream_unavailable");
		const now = this.now();

		for (const [ticket, expiresAt] of this.tickets) if (expiresAt <= now) this.tickets.delete(ticket);
		const ticket = randomBytes(32).toString("base64url");
		const expiresAt = now + TICKET_TTL_MS;
		this.tickets.set(ticket, expiresAt);

		return {
			url: `ws://127.0.0.1:${this.server.port}/stream`,
			protocols: [STREAM_PROTOCOL, `${TICKET_PROTOCOL_PREFIX}${ticket}`],
			expiresAt: new Date(expiresAt).toISOString(),
		};
	}

	status() {
		return this.client
			? { active: true as const, generation: this.client.generation, since: this.client.since }
			: { active: false as const };
	}

	private open(socket: Bun.ServerWebSocket<Session>) {
		const ticket = socket.data.ticket;
		const expiresAt = ticket === null ? undefined : this.tickets.get(ticket);

		if (ticket !== null) this.tickets.delete(ticket);

		if (expiresAt === undefined) {
			this.leave(socket, 4001, "ticket_invalid");

			return;
		}

		if (expiresAt <= this.now()) {
			this.leave(socket, 4002, "ticket_expired");

			return;
		}

		// One live stream per context: a newer handshake replaces the older socket, so double-arming self-heals.
		if (this.client) this.leave(this.client.socket, 4003, "replaced_by_newer_stream");
		this.client = { socket, generation: crypto.randomUUID(), since: new Date(this.now()).toISOString() };
		const { handle, selection, pending } = this.context();
		socket.send(`YELLO ready agent=${handle} selection=${selection} pending=${pending}`);
		this.changed();
	}

	private leave(socket: Bun.ServerWebSocket<Session>, code: number, reason: string) {
		if (this.client?.socket === socket) this.client = undefined;
		socket.send(`YELLO close code=${code} reason=${reason}`);
		socket.close(code, reason);
	}

	/** Close the live socket with a documented code. Tickets already minted stay valid unless reset. */
	disconnect(code: number, reason: string) {
		const client = this.client;

		if (!client) return;
		this.leave(client.socket, code, reason);
		this.changed();
	}

	/** A session change invalidates tickets minted for the previous conversation and its frame budget. */
	reset() {
		this.forget();
		this.disconnect(4003, "session_changed");
	}

	/** An identity switch or revoked binding must not keep feeding a socket armed under the old authority. */
	revoke() {
		this.forget();
		this.disconnect(4005, "identity_changed");
	}

	private forget() {
		this.tickets.clear();
		this.frames.length = 0;
		this.nextDigestAt = 0;
	}

	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		const client = this.client;

		if (
			!client ||
			options.signal?.aborted ||
			(options.deadline !== undefined && options.deadline <= performance.now())
		)
			return {
				kind: "rejected",
				failure: new DeliveryFailure("No Yello stream is attached.", "delivery_disconnected", "retry"),
			};

		// Probes verify the destination accepts input; an attached socket already proves that.
		if (presentation.kind === "probe") return { kind: "success" };

		// Notices share the budget: a burst of chats needing review must not trip the host's suppression.
		if (!this.admit())
			return {
				kind: "rejected",
				failure: new DeliveryFailure("The Yello stream frame budget is exhausted.", "stream_busy", "retry"),
			};

		await options.beforeWrite?.();
		options.signal?.throwIfAborted();

		if (this.client !== client)
			return {
				kind: "rejected",
				failure: new DeliveryFailure("The Yello stream changed.", "delivery_disconnected", "retry"),
			};

		const frame =
			presentation.kind === "message"
				? this.batchFrame(presentation)
				: presentation.kind === "event"
					? this.eventFrame(presentation)
					: this.noticeFrame(presentation);

		// Bun reports a dropped frame as zero bytes, so nothing reached the socket and the caller may retry.
		if (client.socket.send(frame) === 0)
			return {
				kind: "rejected",
				failure: new DeliveryFailure("The Yello stream dropped the frame.", "delivery_disconnected", "retry"),
			};
		this.frames.push(this.now());

		return { kind: "success" };
	}

	/** Beyond the cap, hold batches and notices and send one digest per minute until the backlog drains. */
	private admit() {
		const now = this.now();

		while (this.frames.length && (this.frames[0] ?? now) <= now - BATCH_WINDOW_MS) this.frames.shift();

		if (this.frames.length < BATCH_FRAMES_PER_WINDOW) return true;

		if (now >= this.nextDigestAt) {
			this.nextDigestAt = now + BATCH_WINDOW_MS;
			this.client?.socket.send(
				`YELLO digest batches=${this.context().pending}\nrun: ${cliCommand(["delivery", "status"])}`,
			);
		}

		return false;
	}

	private batchFrame(presentation: Extract<NativePresentation, { kind: "message" }>) {
		const from = this.context().peerHandle(presentation.peerId) ?? presentation.peerId;

		const header = `YELLO batch chat=${presentation.chatId} batch=${presentation.batchId} receipt=${presentation.receipt} from=${from} messages=${presentation.messages.length}`;
		const ack = `ack: acknowledge_batch(chat, batch, receipt) or ${presentation.ack}`;

		const messages = presentation.messages.map(({ at, content }) => clip(`[${at}] ${from}: `, content));

		return fitFrame(header, messages, ack, "messages");
	}

	private eventFrame(presentation: Extract<NativePresentation, { kind: "event" }>) {
		const header = `YELLO events batch=${presentation.batchId} receipt=${presentation.receipt} events=${presentation.events.length}\n${EVENT_INSTRUCTIONS}`;
		const ack = `ack: acknowledge_batch(inbox: true, batch, receipt) or ${presentation.ack}`;

		const events = presentation.events.map(({ at, type, key, instruction, payload }) =>
			clip(`[${at}] ${type} ${key}${instruction ? ` (when: ${line(instruction)})` : ""}: `, payload),
		);

		return fitFrame(header, events, ack, "events");
	}

	private noticeFrame(presentation: Extract<NativePresentation, { kind: "notice" }>) {
		return `YELLO notice${presentation.chatId ? ` chat=${presentation.chatId}` : ""}\n${line(presentation.content)}`;
	}

	async close() {
		this.disconnect(1012, "server_restarting");
		this.tickets.clear();
		this.server?.stop(true);
		this.server = undefined;
	}
}
