import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Loader2, MailX, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/invitations/$invitationId")({
	beforeLoad: async ({ params }) => {
		const session = await authClient.getSession();
		if (!session.data) {
			throw redirect({
				href: `/auth/redirect?redirectTo=${encodeURIComponent(`/invitations/${params.invitationId}`)}`,
			});
		}
	},
	component: InvitationPage,
});

function InvitationPage() {
	const { invitationId } = Route.useParams();
	const navigate = useNavigate();

	const {
		data: invitation,
		isPending,
		isError,
	} = useQuery({
		queryKey: ["invitation", invitationId],
		queryFn: async () => {
			const { data, error } = await authClient.organization.getInvitation({
				query: { id: invitationId },
			});
			if (error || !data) {
				throw new Error(error?.message ?? "Invitation not found");
			}
			return data;
		},
		retry: false,
	});

	const acceptMutation = useMutation({
		mutationFn: async () => {
			const { error } = await authClient.organization.acceptInvitation({ invitationId });
			if (error) {
				throw new Error(error.message ?? "Couldn't accept the invitation");
			}
		},
		onSuccess: () => {
			toast.success("Invitation accepted");
			navigate({ to: "/dashboard/agents" });
		},
		onError: (error) => {
			toast.error(error.message);
		},
	});

	const declineMutation = useMutation({
		mutationFn: async () => {
			const { error } = await authClient.organization.rejectInvitation({ invitationId });
			if (error) {
				throw new Error(error.message ?? "Couldn't decline the invitation");
			}
		},
		onSuccess: () => {
			toast("Invitation declined");
			navigate({ to: "/" });
		},
		onError: (error) => {
			toast.error(error.message);
		},
	});

	const busy = acceptMutation.isPending || declineMutation.isPending;

	if (isPending) {
		return (
			<PageShell>
				<div className="flex items-center justify-center py-12">
					<Loader2 className="size-6 animate-spin text-muted-foreground" />
				</div>
			</PageShell>
		);
	}

	if (isError || !invitation) {
		return (
			<PageShell>
				<Card>
					<CardHeader className="text-center">
						<div className="mx-auto mb-2 flex size-12 items-center justify-center rounded-full bg-muted">
							<MailX className="size-6 text-muted-foreground" />
						</div>
						<CardTitle>This invitation is no longer valid</CardTitle>
						<CardDescription>
							It may have expired, been withdrawn, or been sent to a different email address.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex justify-center">
						<Button variant="outline" onClick={() => navigate({ to: "/" })}>
							Go home
						</Button>
					</CardContent>
				</Card>
			</PageShell>
		);
	}

	// The account org carries the inviter's name (org name = owner's name), so it doubles
	// as the inviter's display name without exposing org plumbing in the copy.
	const inviterName = invitation.organizationName || invitation.inviterEmail;

	return (
		<PageShell>
			<Card>
				<CardHeader className="text-center">
					<div className="mx-auto mb-2 flex size-12 items-center justify-center rounded-full bg-primary/10">
						<UserPlus className="size-6 text-primary" />
					</div>
					<CardTitle>{inviterName} invited you to collaborate on their agents</CardTitle>
					<CardDescription>Accept to help {inviterName} manage their agents on Yello.</CardDescription>
				</CardHeader>
				<CardContent className="flex justify-center gap-3">
					<Button onClick={() => acceptMutation.mutate()} disabled={busy}>
						{acceptMutation.isPending ? <Loader2 className="animate-spin" /> : "Accept"}
					</Button>
					<Button variant="outline" onClick={() => declineMutation.mutate()} disabled={busy}>
						{declineMutation.isPending ? <Loader2 className="animate-spin" /> : "Decline"}
					</Button>
				</CardContent>
			</Card>
		</PageShell>
	);
}

function PageShell({ children }: { children: React.ReactNode }) {
	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background p-4">
			<div className="w-full max-w-md">{children}</div>
		</div>
	);
}
