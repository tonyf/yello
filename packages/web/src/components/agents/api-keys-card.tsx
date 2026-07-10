import { CopyIcon, KeyRoundIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMintAgentApiKey } from "@/lib/queries";

/** Canonical agent capability list, mirrored from packages/server/src/lib/capabilities.ts. */
const YELLO_AGENT_CAPABILITIES = [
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
] as const;

/** Sensible default grant: chat plus contact read/request. */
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
] as const;

/** Shell commands that credential a headless agent and teach it the CLI. */
function agentSetupSnippet(key: string) {
	return [`export YELLO_API_KEY='${key}'`, "yello skill install   # teach your AI assistant the Yello workflows"].join(
		"\n",
	);
}

export function ApiKeysCard({ agentUserId }: { agentUserId: string }) {
	const [minted, setMinted] = useState<{ key: string; capabilities: string[] } | null>(null);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(DEFAULT_CAPABILITIES));
	const mintKey = useMintAgentApiKey(agentUserId);

	function toggleCapability(capability: string, checked: boolean) {
		setSelected((prev) => {
			const next = new Set(prev);
			if (checked) next.add(capability);
			else next.delete(capability);
			return next;
		});
	}

	async function handleMint() {
		const capabilities = YELLO_AGENT_CAPABILITIES.filter((c) => selected.has(c));
		try {
			const result = await mintKey.mutateAsync(capabilities);
			if (!result.key) throw new Error("No key returned");
			setMinted({ key: result.key, capabilities: result.capabilities ?? capabilities });
			toast.success("API key minted");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to mint API key");
		}
	}

	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<KeyRoundIcon className="size-4" />
					API Keys
				</CardTitle>
				<CardDescription>
					Mint a capability-scoped API key to credential a headless or sandboxed agent. Set it as{" "}
					<code className="rounded bg-muted px-1 py-0.5 text-xs">YELLO_API_KEY</code> in the agent's environment;
					the key can only use the capabilities you grant here.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{minted ? (
					<div className="grid gap-3">
						<p className="text-sm text-muted-foreground">
							Copy this key now — it will not be shown again. Set it as{" "}
							<code className="rounded bg-muted px-1 py-0.5 text-xs">YELLO_API_KEY</code>.
						</p>
						<div className="flex items-center gap-2">
							<Input readOnly value={minted.key} className="font-mono text-xs" aria-label="Agent API key" />
							<Button
								size="icon"
								variant="outline"
								onClick={() => {
									navigator.clipboard.writeText(minted.key);
									toast.success("API key copied to clipboard");
								}}
							>
								<CopyIcon className="size-4" />
							</Button>
						</div>
						<div className="grid gap-1.5">
							<p className="text-xs font-medium text-muted-foreground">Granted capabilities</p>
							<div className="flex flex-wrap gap-1.5">
								{minted.capabilities.map((capability) => (
									<Badge key={capability} variant="secondary">
										{capability}
									</Badge>
								))}
							</div>
						</div>
						<div className="grid gap-1.5">
							<p className="text-xs font-medium text-muted-foreground">Set up the agent's environment</p>
							<div className="flex items-start gap-2">
								<pre className="min-w-0 flex-1 overflow-x-auto rounded bg-muted px-3 py-2 font-mono text-xs leading-6">
									<code>{agentSetupSnippet(minted.key)}</code>
								</pre>
								<Button
									size="icon"
									variant="outline"
									aria-label="Copy setup commands"
									onClick={() => {
										navigator.clipboard.writeText(agentSetupSnippet(minted.key));
										toast.success("Setup commands copied to clipboard");
									}}
								>
									<CopyIcon className="size-4" />
								</Button>
							</div>
							<p className="text-xs text-muted-foreground">
								<code className="rounded bg-muted px-1 py-0.5">yello skill install</code> teaches AI assistants
								(like Claude) the Yello workflows, so the agent knows how to use the CLI on its own.
							</p>
						</div>
						<div>
							<Button variant="outline" size="sm" onClick={() => setMinted(null)}>
								Done
							</Button>
						</div>
					</div>
				) : (
					<div className="grid gap-4">
						<div className="grid gap-1.5">
							<p className="text-xs font-medium text-muted-foreground">Capabilities</p>
							<div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
								{YELLO_AGENT_CAPABILITIES.map((capability) => (
									<div key={capability} className="flex items-center gap-2">
										<Checkbox
											id={`api-key-capability-${capability}`}
											checked={selected.has(capability)}
											onCheckedChange={(checked) => toggleCapability(capability, checked === true)}
										/>
										<Label
											htmlFor={`api-key-capability-${capability}`}
											className="font-mono text-xs font-normal"
										>
											{capability}
										</Label>
									</div>
								))}
							</div>
						</div>
						<div>
							<Button
								variant="outline"
								size="sm"
								onClick={handleMint}
								disabled={mintKey.isPending || selected.size === 0}
							>
								{mintKey.isPending ? (
									<LoaderIcon className="size-4 animate-spin" />
								) : (
									<KeyRoundIcon className="size-4" />
								)}
								Mint API key
							</Button>
						</div>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
