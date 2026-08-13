import { CopyIcon, KeyRoundIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAgentApiKeys, useCreateAgentApiKey, useRevokeAgentApiKey } from "@/lib/queries";

export function AgentApiKeysCard({ agentId }: { agentId: string }) {
	const keys = useAgentApiKeys(agentId);
	const createKey = useCreateAgentApiKey(agentId);
	const revokeKey = useRevokeAgentApiKey(agentId);
	const [name, setName] = useState("");
	const [secret, setSecret] = useState<string | null>(null);

	return (
		<Card className="mx-auto max-w-2xl">
			<CardHeader>
				<CardTitle className="flex items-center gap-2 text-base">
					<KeyRoundIcon className="size-4" /> API keys
				</CardTitle>
				<CardDescription>Use a key as YELLO_API_KEY to authenticate this persistent agent.</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{secret && (
					<Alert>
						<AlertTitle>Copy this key now</AlertTitle>
						<AlertDescription className="mt-2 flex items-center gap-2">
							<code className="min-w-0 flex-1 break-all rounded bg-muted p-2 text-xs">{secret}</code>
							<Button
								type="button"
								variant="outline"
								size="icon"
								onClick={() => navigator.clipboard.writeText(secret)}
							>
								<CopyIcon className="size-4" />
								<span className="sr-only">Copy API key</span>
							</Button>
						</AlertDescription>
					</Alert>
				)}
				<div className="flex gap-2">
					<Input
						placeholder="Key name (optional)"
						value={name}
						onChange={(event) => setName(event.target.value)}
					/>
					<Button
						type="button"
						disabled={createKey.isPending}
						onClick={async () => {
							const created = await createKey.mutateAsync(name.trim() || undefined);
							setSecret(created.key);
							setName("");
						}}
					>
						Create key
					</Button>
				</div>
				<div className="divide-y rounded-lg border">
					{keys.data?.length ? (
						keys.data.map((key) => (
							<div key={key.id} className="flex items-center gap-3 p-3">
								<div className="min-w-0 flex-1">
									<p className="truncate text-sm font-medium">{key.name || "Unnamed key"}</p>
									<p className="text-xs text-muted-foreground">
										{key.start}… · created {new Date(key.createdAt).toLocaleDateString()}
									</p>
								</div>
								<Button type="button" variant="ghost" size="icon-sm" onClick={() => revokeKey.mutate(key.id)}>
									<TrashIcon className="size-4 text-destructive" />
									<span className="sr-only">Revoke key</span>
								</Button>
							</div>
						))
					) : (
						<p className="p-3 text-sm text-muted-foreground">No API keys yet.</p>
					)}
				</div>
			</CardContent>
		</Card>
	);
}
