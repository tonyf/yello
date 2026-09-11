import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { FileAgentStorage } from "@/lib/agent-storage";
import { ClaudeAdapter } from "@/lib/delivery/claude";
import { CodexAdapter } from "@/lib/delivery/codex";
import { assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import { refreshBinding } from "./binding-observation";
import { prepareCodexStartup } from "./codex-startup";
import { ConnectorBinding, connectorHandler } from "./connector-binding";
import { ConnectorDelivery } from "./connector-delivery";
import { monitorFileChanges } from "./file-change-monitor";
import type { HookHost } from "./input";
import { claimNativeContext } from "./native-owner";
import { type NativeRegistration, readRegistration } from "./registration";
import { claimRegistration, rotateRegistration } from "./registration-file";

export type ConnectorOptions = {
	via: HookHost;
	contextKey: string;
	serverUrl: string;
	registration: string;
	nativeSocket?: string;
	channelEnabled?: boolean;
};

function privateDirectory(path: string) {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const stat = lstatSync(path);

	if (
		!stat.isDirectory() ||
		stat.isSymbolicLink() ||
		(stat.mode & 0o077) !== 0 ||
		(process.getuid && stat.uid !== process.getuid())
	)
		throw new CliError("Use a private directory for native connection registration.", "native_registration_invalid");
}

export async function runConnector(options: ConnectorOptions, transport?: Transport) {
	assertNativeDeliveryPlatform();
	const release = claimNativeContext(options.contextKey);

	try {
		return await new NativeConnector(options).run(transport);
	} finally {
		release();
	}
}

class NativeConnector {
	private closed = false;
	private everBound = false;
	private registered = false;
	private finish: () => void = () => {};
	private readonly stopped = new Promise<void>((resolve) => {
		this.finish = resolve;
	});
	private readonly adapter: CodexAdapter | ClaudeAdapter;
	private readonly registration: NativeRegistration;
	private readonly binding: ConnectorBinding;
	private readonly delivery: ConnectorDelivery;
	private readonly socketDirectory: string;
	private server?: Bun.Server<undefined>;
	private releaseRegistration?: () => void;
	private codex?: Awaited<ReturnType<typeof prepareCodexStartup>>;
	private unwatch?: () => void;
	private unboundTimer?: ReturnType<typeof setTimeout>;
	private readonly stateFile: string;
	private readonly unboundDeadline = Date.now() + 60000;

	constructor(private readonly options: ConnectorOptions) {
		if (!isAbsolute(options.registration))
			throw new CliError("Use an absolute registration path.", "invalid_arguments");
		privateDirectory(dirname(options.registration));
		// macOS Unix socket paths have a much smaller limit than configuration paths.
		this.socketDirectory = mkdtempSync(
			join(process.platform === "darwin" ? "/tmp" : tmpdir(), "yello-native-socket-"),
		);
		this.registration = {
			version: 1,
			protocolVersion: 2,
			via: options.via,
			contextKey: options.contextKey,
			serverUrl: options.serverUrl,
			generation: crypto.randomUUID(),
			socket: join(this.socketDirectory, "control.sock"),
			token: crypto.randomUUID() + crypto.randomUUID(),
			nativeSocket: options.nativeSocket,
		};
		this.adapter =
			options.via === "codex"
				? CodexAdapter.forSocket(options.contextKey.slice(6), options.nativeSocket ?? "", this.stop, this.stop)
				: new ClaudeAdapter({
						read: (input) => this.delivery.nativeRequest("read", input),
						acknowledge: (input) => this.delivery.nativeRequest("ack", input),
						closed: this.stop,
					});
		const storage = new FileAgentStorage();
		this.stateFile = storage.file;
		this.binding = new ConnectorBinding(storage, this.registration, options.registration);
		this.delivery = new ConnectorDelivery(
			storage,
			this.registration,
			options.registration,
			this.binding,
			this.adapter,
			() => !this.closed && (this.options.via !== "codex" || this.codex?.ready() === true),
		);
	}
	private stop = () => {
		this.closed = true;
		void this.delivery?.close().catch(() => {});
		this.finish();
	};
	private refresh = () => {
		if (this.closed) return;
		refreshBinding({
			owned: () =>
				!this.registered || readRegistration(this.options.registration).generation === this.registration.generation,
			observe: () => this.binding.observe(),
			invalidate: (error) => this.delivery.invalidate(error),
			clear: () => this.binding.clear(),
			rotate: () => {
				if (this.registered) rotateRegistration(this.options.registration, this.registration);
			},
			stop: this.stop,
		});

		if (!this.closed) this.delivery.refresh();
	};
	private handler() {
		return connectorHandler(this.registration, this.binding, {
			closed: () => this.closed,
			initialized: () =>
				this.adapter instanceof CodexAdapter
					? Promise.resolve(this.codex?.ready() === true && !this.closed)
					: this.adapter.ready(),
			channelEnabled: this.options.via === "codex" || this.options.channelEnabled === true,
			refresh: this.refresh,
			stop: this.stop,
			bound: (record) => {
				this.everBound = true;
				this.delivery.bind(record);
			},
			request: (action, payload, identity, signal) => this.delivery.request(action, payload, identity, signal),
			deliveryState: () => this.delivery.state(),
		});
	}
	async run(transport?: Transport) {
		this.unwatch = monitorFileChanges([this.options.registration, this.stateFile], this.refresh);
		this.unboundTimer = setTimeout(
			() => {
				if (this.options.via === "codex" && !this.everBound && !this.binding.selected) this.stop();
			},
			Math.max(0, this.unboundDeadline - Date.now()),
		);
		process.once("SIGTERM", this.stop);
		process.once("SIGINT", this.stop);

		try {
			if (this.adapter instanceof CodexAdapter)
				this.codex = await prepareCodexStartup(this.adapter, this.stop, () => this.delivery.connectionChanged());
			this.server = Bun.serve({
				unix: this.registration.socket,
				maxRequestBodySize: 1048576,
				fetch: this.handler(),
			});
			chmodSync(this.registration.socket, 0o600);

			if (this.closed)
				throw new CliError("Native connection closed before registration.", "native_connection_failed");
			this.releaseRegistration = await claimRegistration(this.options.registration, this.registration);
			this.registered = true;

			if (this.adapter instanceof ClaudeAdapter) {
				const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
				await this.adapter.attach(transport ?? new StdioServerTransport());
			}

			await this.stopped;
		} finally {
			await this.close();
		}
	}
	private async close() {
		this.unwatch?.();
		clearTimeout(this.unboundTimer);
		process.off("SIGTERM", this.stop);
		process.off("SIGINT", this.stop);
		this.server?.stop(true);
		await this.delivery.close();
		await this.codex?.close();
		await this.adapter.close();
		rmSync(this.socketDirectory, { recursive: true, force: true });
		removeRegistration(this.options.registration, this.registration.generation, this.registered);
		this.releaseRegistration?.();
	}
}

function removeRegistration(path: string, generation: string, registered: boolean) {
	if (!registered) return;

	try {
		if (readRegistration(path).generation === generation) unlinkSync(path);
	} catch {
		/* Host may have removed its registration. */
	}
}
