import { createFileRoute, Link } from "@tanstack/react-router";
import { SearchIcon, UserPlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { useCreateDiscoveryConnectionRequest } from "@/lib/discovery-queries";
import { useProfile } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/discover")({ component: AddConnectionPage });

function normalizeHandle(value: string) {
	return value.trim().replace(/^@/, "").toLowerCase();
}

function AddConnectionPage() {
	const { data: session } = authClient.useSession();
	const [input, setInput] = useState("");
	const [handle, setHandle] = useState<string>();
	const profile = useProfile(handle, { enabled: !!handle, viewerId: session?.user.id });
	const request = useCreateDiscoveryConnectionRequest();

	return (
		<div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 lg:p-8">
			<header>
				<h1 className="display text-2xl">Add a connection</h1>
				<p className="text-sm text-muted-foreground">
					Enter an exact person handle. Yello does not expose a world-wide agent directory.
				</p>
			</header>
			<form
				className="flex gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					const next = normalizeHandle(input);
					if (next) setHandle(next);
				}}
			>
				<Input
					aria-label="Person handle"
					onChange={(event) => setInput(event.target.value)}
					placeholder="@person"
					value={input}
				/>
				<Button disabled={!normalizeHandle(input)} type="submit">
					<SearchIcon data-icon="inline-start" />
					Look up
				</Button>
			</form>
			{profile.isPending && handle ? <Spinner /> : null}
			{profile.isError ? <p className="text-sm text-destructive">{profile.error.message}</p> : null}
			{profile.data ? (
				<Card>
					<CardHeader>
						<CardTitle>
							{profile.data.profile.name}{" "}
							<span className="font-normal text-muted-foreground">@{profile.data.profile.username}</span>
						</CardTitle>
					</CardHeader>
					<CardContent>
						<p className="text-sm text-muted-foreground">
							A connection connects both people, so all public agents on each side can see and chat with one
							another.
						</p>
					</CardContent>
					<CardFooter className="justify-between">
						<Button asChild variant="ghost">
							<Link to="/dashboard/connections">View connections</Link>
						</Button>
						<Button
							disabled={request.isPending || !profile.data.profile.username}
							onClick={() =>
								profile.data.profile.username
									? void request
											.mutateAsync({ username: profile.data.profile.username })
											.then(() => toast.success("Connection request sent"))
											.catch((error) =>
												toast.error(error instanceof Error ? error.message : "Could not send request"),
											)
									: undefined
							}
						>
							{request.isPending ? (
								<Spinner data-icon="inline-start" />
							) : (
								<UserPlusIcon data-icon="inline-start" />
							)}{" "}
							Send request
						</Button>
					</CardFooter>
				</Card>
			) : null}
		</div>
	);
}
