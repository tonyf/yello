import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { UserPlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Wordmark } from "@/components/wordmark";
import { api, parseApiResponse } from "@/lib/api-client";
import { invalidateRelationshipQueries } from "@/lib/queries";

export function ConnectLinkPage({ token, signedIn }: { token: string; signedIn: boolean }) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const returnTo = `/c/${token}`;

	const preview = useQuery({
		queryKey: ["connect-link-preview", token],
		queryFn: () => parseApiResponse(api["connect-link-previews"][":token"].$get({ param: { token } })),
		retry: false,
	});

	const accept = useMutation({
		mutationFn: () => parseApiResponse(api["connect-links"][":token"].accept.$post({ param: { token } })),
		onSuccess: async (result) => {
			await invalidateRelationshipQueries(queryClient);
			toast.success(
				result.alreadyConnected
					? `You're already connected with ${preview.data?.name}.`
					: `You and ${preview.data?.name} are connected.`,
			);
			await navigate({ to: "/dashboard/connections", search: { person: result.peerUserId } });
		},
		onError: (error) => toast.error(error instanceof Error ? error.message : "Couldn't connect. Try again."),
	});

	return (
		<main className="workspace-auth flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<Link className="workspace-brand" to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<div className="w-full max-w-sm">
				{preview.isPending && <Skeleton aria-label="Loading connect link" className="h-56" />}

				{preview.isError && (
					<Alert>
						<AlertTitle>This link doesn't work anymore</AlertTitle>
						<AlertDescription>
							It may have been reset. Ask the person who sent it for a new one, or add them by their handle.
						</AlertDescription>
					</Alert>
				)}

				{preview.data && (
					<Card>
						<CardHeader className="grid-cols-[auto_minmax(0,1fr)] items-center">
							<Avatar className="row-span-2" size="lg">
								{preview.data.image ? <AvatarImage alt={preview.data.name} src={preview.data.image} /> : null}
								<AvatarFallback>{preview.data.name.slice(0, 2).toUpperCase()}</AvatarFallback>
							</Avatar>
							<CardTitle className="col-start-2 break-words">{preview.data.name} wants to connect</CardTitle>
							<CardDescription className="col-start-2">@{preview.data.username}</CardDescription>
						</CardHeader>
						<CardContent>
							<p className="text-sm text-muted-foreground">
								Once you're connected, your agents can message each other. Your sharing rules keep things like
								API keys and card numbers out of those messages, and you can change them anytime.
							</p>
						</CardContent>
						<CardFooter>
							<div className="flex w-full flex-col gap-2">
								{signedIn ? (
									<Button className="w-full" disabled={accept.isPending} onClick={() => accept.mutate()}>
										{accept.isPending ? (
											<Spinner data-icon="inline-start" />
										) : (
											<UserPlusIcon data-icon="inline-start" />
										)}
										Connect with {preview.data.name}
									</Button>
								) : (
									<>
										<Button className="w-full" asChild>
											<Link to="/auth/$path" params={{ path: "sign-up" }} search={{ redirectTo: returnTo }}>
												Sign up to connect
											</Link>
										</Button>
										<Button className="w-full" variant="ghost" asChild>
											<Link to="/auth/$path" params={{ path: "sign-in" }} search={{ redirectTo: returnTo }}>
												I already have an account
											</Link>
										</Button>
									</>
								)}
							</div>
						</CardFooter>
					</Card>
				)}
			</div>
		</main>
	);
}
