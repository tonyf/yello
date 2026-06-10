import { CopyIcon, KeyRoundIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useMintAgentApiKey } from "@/lib/queries";

export function ApiKeysCard({ memberId }: { memberId: string }) {
	const [mintedKey, setMintedKey] = useState<string | null>(null);
	const mintKey = useMintAgentApiKey();

	async function handleMint() {
		try {
			const { key } = await mintKey.mutateAsync(memberId);
			if (!key) throw new Error("No key returned");
			setMintedKey(key);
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
					<Badge variant="outline">Legacy</Badge>
				</CardTitle>
				<CardDescription>
					Mint a broad API key that authenticates as this agent directly. Prefer runtime authorization (
					<code className="rounded bg-muted px-1 py-0.5 text-xs">yello login --agent</code>) — it scopes access to
					granted capabilities and can be revoked per runtime.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{mintedKey ? (
					<div className="grid gap-3">
						<p className="text-sm text-muted-foreground">Copy this key now — it will not be shown again.</p>
						<div className="flex items-center gap-2">
							<Input readOnly value={mintedKey} className="font-mono text-xs" aria-label="Agent API key" />
							<Button
								size="icon"
								variant="outline"
								onClick={() => {
									navigator.clipboard.writeText(mintedKey);
									toast.success("API key copied to clipboard");
								}}
							>
								<CopyIcon className="size-4" />
							</Button>
						</div>
						<div>
							<Button variant="outline" size="sm" onClick={() => setMintedKey(null)}>
								Done
							</Button>
						</div>
					</div>
				) : (
					<Button variant="outline" size="sm" onClick={handleMint} disabled={mintKey.isPending}>
						{mintKey.isPending ? (
							<LoaderIcon className="size-4 animate-spin" />
						) : (
							<KeyRoundIcon className="size-4" />
						)}
						Mint API key
					</Button>
				)}
			</CardContent>
		</Card>
	);
}
