import { AGENT_CAPABILITY, DEFAULT_AGENT_CAPABILITIES } from "@server/protocol/capabilities";

export type { AgentCapability } from "@server/protocol/capabilities";

export { AGENT_CAPABILITY, AGENT_CAPABILITY_NAMES, DEFAULT_AGENT_CAPABILITIES } from "@server/protocol/capabilities";

const defaults = new Set<string>(DEFAULT_AGENT_CAPABILITIES);

// Only persistent agents can subscribe to events, so a bootstrapping ephemeral runtime may lack the grant,
// as runtimes registered by CLIs that predate event subscriptions do.
const optionalAtBootstrap = new Set<string>([AGENT_CAPABILITY.eventsSubscribe]);

/** Silent bootstrap accepts only default grants, and every default except those optional at bootstrap. */
export function hasBootstrapGrants(granted: Set<string>) {
	return (
		[...granted].every((capability) => defaults.has(capability)) &&
		[...defaults].every((capability) => granted.has(capability) || optionalAtBootstrap.has(capability))
	);
}
