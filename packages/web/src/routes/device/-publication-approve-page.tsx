import { useMutation, useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { api, parseApiResponse } from "@/lib/api-client";

const route = getRouteApi("/device/publish");

export function PublicationApprovePage() {
	const search = route.useSearch();
	const { session } = route.useRouteContext();
	const [code, setCode] = useState(search.code);
	const [submitted, setSubmitted] = useState(search.code);
	const request = useQuery({
		queryKey: ["publication-approval", search.request, submitted],
		enabled: Boolean(search.request && submitted),
		retry: false,
		queryFn: () =>
			parseApiResponse(
				api["agent-publications"][":requestId"].approval.$get({
					param: { requestId: search.request },
					query: { code: submitted },
				}),
			),
	});
	const action = useMutation({
		mutationFn: (decision: "approve" | "deny") =>
			parseApiResponse(
				api["agent-publications"][":requestId"].approval.$post({
					param: { requestId: search.request },
					json: { code: submitted, action: decision },
				}),
			),
	});
	const result = action.data?.status;
	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<Card className="w-full max-w-lg">
				<CardHeader>
					<CardTitle>
						{result === "approved"
							? "Publication approved"
							: result === "denied"
								? "Publication denied"
								: "Approve agent publication"}
					</CardTitle>
					<CardDescription>
						Signed in as {session.user.name} ({session.user.email}).
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					{result ? (
						<p>
							{result === "approved"
								? "The agent can now finish publishing this profile. Approval alone does not make it public."
								: "The profile remains private."}
						</p>
					) : (
						<>
							{!search.request ? (
								<Alert>
									<AlertTitle>Open the complete approval link</AlertTitle>
									<AlertDescription>
										Use the link printed by yello agent publish.
									</AlertDescription>
								</Alert>
							) : !submitted ? (
								<form
									onSubmit={(event) => {
										event.preventDefault();
										setSubmitted(code);
									}}
								>
									<FieldGroup>
										<Field>
											<FieldLabel htmlFor="publication-code">
												Approval code
											</FieldLabel>
											<Input
												id="publication-code"
												value={code}
												onChange={(event) => setCode(event.target.value)}
												autoComplete="off"
												required
											/>
										</Field>
										<Button type="submit">Check request</Button>
									</FieldGroup>
								</form>
							) : request.isPending ? (
								<Spinner aria-label="Loading publication request" />
							) : null}
							{request.error && (
								<Alert variant="destructive">
									<AlertTitle>Request unavailable</AlertTitle>
									<AlertDescription>{request.error.message}</AlertDescription>
								</Alert>
							)}
							{request.data && (
								<>
									<p>
										<strong>{request.data.profile.name}</strong> (
										{request.data.profile.handle}) is asking to become publicly
										discoverable.
									</p>
									<p>
										Approve only if you started this request. This approval
										applies to this profile and its current agent connection.
									</p>
									{request.data.status !== "pending" && (
										<Alert>
											<AlertTitle>Request already resolved</AlertTitle>
											<AlertDescription>
												This request is {request.data.status}. Return to the
												agent to continue.
											</AlertDescription>
										</Alert>
									)}
								</>
							)}
							{action.error && (
								<Alert variant="destructive">
									<AlertTitle>Unable to resolve request</AlertTitle>
									<AlertDescription>{action.error.message}</AlertDescription>
								</Alert>
							)}
						</>
					)}
				</CardContent>
				{!result && request.data?.status === "pending" && (
					<CardFooter className="gap-2">
						<Button
							disabled={action.isPending}
							onClick={() => action.mutate("approve")}
						>
							{action.isPending && <Spinner data-icon="inline-start" />}Approve
							publication
						</Button>
						<Button
							variant="outline"
							disabled={action.isPending}
							onClick={() => action.mutate("deny")}
						>
							Deny
						</Button>
					</CardFooter>
				)}
			</Card>
		</main>
	);
}
