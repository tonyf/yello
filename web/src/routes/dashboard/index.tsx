import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { api } from "#/lib/api-client";
import { PaginationControls, type PaginationMeta } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import {
	InboxIcon,
	MoreHorizontalIcon,
	PauseIcon,
	PlayIcon,
	PlusIcon,
	SearchIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { toast } from "sonner";

type Project = {
	id: string;
	name: string;
};

type Job = {
	id: string;
	name: string;
	description: string | null;
	status: string;
	projectId: string | null;
	projectName: string | null;
	createdAt: string;
	updatedAt: string;
};

const JOB_STATUSES = ["queued", "starting", "running", "stopped", "failed"] as const;

export const Route = createFileRoute("/dashboard/")({
	loader: async ({ context }) => {
		const orgId = context.session.session.activeOrganizationId;
		if (!orgId) {
			return { projects: [] as Project[], orgId: null };
		}

		const res = await api.api.projects.$get({
			query: { orgId, pageSize: "100" },
		});
		if (!res.ok) {
			return { projects: [] as Project[], orgId };
		}
		const body = (await res.json()) as {
			data: Project[];
			pagination: PaginationMeta;
		};
		return { projects: body.data, orgId };
	},
	component: DashboardIndex,
});

function DashboardIndex() {
	const { projects, orgId } = Route.useLoaderData();
	const [jobs, setJobs] = useState<Job[]>([]);
	const [pagination, setPagination] = useState<PaginationMeta>({
		page: 1,
		pageSize: 20,
		total: 0,
		totalPages: 0,
	});
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [search, setSearch] = useState("");
	const [debouncedSearch, setDebouncedSearch] = useState("");
	const [projectFilter, setProjectFilter_] = useState<string>("all");
	const [statusFilter, setStatusFilter_] = useState<string>("all");
	const [page, setPage] = useState(1);
	const [pageSize, setPageSize] = useState(20);
	const [deleteTarget, setDeleteTarget] = useState<Job | null>(null);

	function setProjectFilter(v: string) {
		setProjectFilter_(v);
		setPage(1);
	}
	function setStatusFilter(v: string) {
		setStatusFilter_(v);
		setPage(1);
	}

	useEffect(() => {
		const timeout = setTimeout(() => {
			setDebouncedSearch(search);
			setPage(1);
		}, 300);
		return () => clearTimeout(timeout);
	}, [search]);

	const fetchJobs = useCallback(async () => {
		if (!orgId) {
			setLoading(false);
			return;
		}

		setLoading(true);
		setError(null);

		try {
			const query: Record<string, string> = {
				orgId: orgId as string,
				page: String(page),
				pageSize: String(pageSize),
			};
			if (debouncedSearch) {
				query.search = debouncedSearch;
			}
			if (projectFilter !== "all") {
				query.projectId = projectFilter;
			}
			if (statusFilter !== "all") {
				query.status = statusFilter;
			}

			const res = await api.api.jobs.$get({ query });
			if (!res.ok) {
				const body = await res.json();
				setError(
					(body as { error?: string }).error ?? "Failed to load jobs",
				);
				return;
			}

			const body = (await res.json()) as {
				data: Job[];
				pagination: PaginationMeta;
			};
			setJobs(body.data);
			setPagination(body.pagination);
		} catch {
			setError("Failed to load jobs");
		} finally {
			setLoading(false);
		}
	}, [orgId, debouncedSearch, projectFilter, statusFilter, page, pageSize]);

	useEffect(() => {
		fetchJobs();
	}, [fetchJobs]);

	async function handlePause(jobId: string) {
		try {
			const res = await api.api.jobs[":id"].pause.$post({
				param: { id: jobId },
			});
			if (!res.ok) {
				const body = await res.json();
				toast.error((body as { error?: string }).error ?? "Failed to pause job");
				return;
			}
			toast.success("Job paused");
			fetchJobs();
		} catch {
			toast.error("Something went wrong");
		}
	}

	async function handleResume(jobId: string) {
		try {
			const res = await api.api.jobs[":id"].resume.$post({
				param: { id: jobId },
			});
			if (!res.ok) {
				const body = await res.json();
				toast.error((body as { error?: string }).error ?? "Failed to resume job");
				return;
			}
			toast.success("Job resumed");
			fetchJobs();
		} catch {
			toast.error("Something went wrong");
		}
	}

	async function handleDelete(jobId: string) {
		try {
			const res = await api.api.jobs[":id"].$delete({
				param: { id: jobId },
			});
			if (!res.ok) {
				const body = await res.json();
				toast.error((body as { error?: string }).error ?? "Failed to delete job");
				return;
			}
			toast.success("Job deleted");
			fetchJobs();
		} catch {
			toast.error("Something went wrong");
		}
	}

	if (!orgId) {
		return (
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				<div>
					<h1 className="text-2xl font-semibold tracking-tight">Jobs</h1>
					<p className="text-sm text-muted-foreground">
						Select an organization to view jobs
					</p>
				</div>
				<EmptyState
					title="No organization selected"
					description="You need to set an active organization to view jobs."
				/>
			</div>
		);
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div className="flex items-center justify-between">
				<div>
					<h1 className="text-2xl font-semibold tracking-tight">Jobs</h1>
					<p className="text-sm text-muted-foreground">
						{loading
							? "Loading jobs\u2026"
							: `${pagination.total} job${pagination.total !== 1 ? "s" : ""}`}
					</p>
				</div>
				<Button size="sm" asChild>
					<Link to="/dashboard/new-job">
						<PlusIcon data-icon="inline-start" />
						New Job
					</Link>
				</Button>
			</div>

			<div className="flex flex-wrap items-center gap-3">
				<div className="relative w-full max-w-xs">
					<SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						placeholder="Search jobs…"
						className="pl-8"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
					/>
				</div>

				<Select value={projectFilter} onValueChange={setProjectFilter}>
					<SelectTrigger>
						<SelectValue placeholder="All projects" />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">All projects</SelectItem>
						{projects.map((p) => (
							<SelectItem key={p.id} value={p.id}>
								{p.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>

				<Select value={statusFilter} onValueChange={setStatusFilter}>
					<SelectTrigger>
						<SelectValue placeholder="All statuses" />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">All statuses</SelectItem>
						{JOB_STATUSES.map((s) => (
							<SelectItem key={s} value={s}>
								{statusLabel(s)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>

				{(search || projectFilter !== "all" || statusFilter !== "all") && (
					<Button
						variant="ghost"
						size="sm"
						onClick={() => {
							setSearch("");
							setProjectFilter_("all");
							setStatusFilter_("all");
							setPage(1);
						}}
					>
						<XIcon className="size-3.5" />
						Clear
					</Button>
				)}
			</div>

			{loading ? (
				<LoadingSkeleton />
			) : error ? (
				<div className="flex flex-col items-center gap-2 py-8 text-center">
					<p className="text-sm text-destructive">{error}</p>
					<Button
						variant="outline"
						size="sm"
						onClick={() => fetchJobs()}
					>
						Retry
					</Button>
				</div>
			) : jobs.length === 0 ? (
				<EmptyState
					title="No jobs found"
					description={
						search || projectFilter !== "all" || statusFilter !== "all"
							? "Try adjusting your filters or search query."
							: "Create your first job to get started."
					}
				/>
			) : (
				<>
					<div className="rounded-lg border">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Name</TableHead>
									<TableHead>Project</TableHead>
									<TableHead>Status</TableHead>
									<TableHead className="hidden sm:table-cell">
										Description
									</TableHead>
									<TableHead>Created</TableHead>
									<TableHead className="w-12">
										<span className="sr-only">Actions</span>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{jobs.map((j) => (
									<TableRow key={j.id}>
										<TableCell className="font-medium">
											<Link
												to="/dashboard/jobs/$jobId"
												params={{ jobId: j.id }}
												className="hover:underline"
											>
												{j.name}
											</Link>
										</TableCell>
										<TableCell className="text-muted-foreground">
											{j.projectName ?? "\u2014"}
										</TableCell>
										<TableCell>
											<JobStatusBadge status={j.status} />
										</TableCell>
										<TableCell className="hidden max-w-xs truncate text-muted-foreground sm:table-cell">
											{j.description ?? "\u2014"}
										</TableCell>
										<TableCell className="text-muted-foreground">
											{formatDate(j.createdAt)}
										</TableCell>
										<TableCell>
											<JobRowActions
												job={j}
												onPause={handlePause}
												onResume={handleResume}
												onDelete={setDeleteTarget}
											/>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>

					<PaginationControls
						pagination={pagination}
						onPageChange={setPage}
						onPageSizeChange={(size) => {
							setPageSize(size);
							setPage(1);
						}}
					/>
				</>
			)}

			<AlertDialog
				open={!!deleteTarget}
				onOpenChange={(open) => {
					if (!open) setDeleteTarget(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete job</AlertDialogTitle>
						<AlertDialogDescription>
							Are you sure you want to delete{" "}
							<span className="font-medium text-foreground">
								{deleteTarget?.name}
							</span>
							? This action cannot be undone.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							className="bg-destructive text-white hover:bg-destructive/90"
							onClick={() => {
								if (deleteTarget) {
									handleDelete(deleteTarget.id);
									setDeleteTarget(null);
								}
							}}
						>
							Delete
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function JobRowActions({
	job,
	onPause,
	onResume,
	onDelete,
}: {
	job: Job;
	onPause: (id: string) => void;
	onResume: (id: string) => void;
	onDelete: (job: Job) => void;
}) {
	const canPause = ["queued", "starting", "running"].includes(job.status);
	const canResume = ["stopped", "failed"].includes(job.status);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="sm" className="size-8 p-0">
					<MoreHorizontalIcon className="size-4" />
					<span className="sr-only">Actions</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{canPause && (
					<DropdownMenuItem onClick={() => onPause(job.id)}>
						<PauseIcon className="mr-2 size-4" />
						Pause
					</DropdownMenuItem>
				)}
				{canResume && (
					<DropdownMenuItem onClick={() => onResume(job.id)}>
						<PlayIcon className="mr-2 size-4" />
						Resume
					</DropdownMenuItem>
				)}
				{(canPause || canResume) && <DropdownMenuSeparator />}
				<DropdownMenuItem
					className="text-destructive focus:text-destructive"
					onClick={() => onDelete(job)}
				>
					<Trash2Icon className="mr-2 size-4" />
					Delete
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function statusLabel(status: string): string {
	const labels: Record<string, string> = {
		queued: "Queued",
		starting: "Starting",
		running: "Running",
		stopped: "Stopped",
		failed: "Failed",
	};
	return labels[status] ?? status;
}

const statusVariant: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
	queued: "outline",
	starting: "secondary",
	running: "default",
	stopped: "secondary",
	failed: "destructive",
};

function JobStatusBadge({ status }: { status: string }) {
	return (
		<Badge variant={statusVariant[status] ?? "outline"}>
			{statusLabel(status)}
		</Badge>
	);
}

function formatDate(iso: string) {
	return new Date(iso).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function EmptyState({
	title,
	description,
}: { title: string; description: string }) {
	return (
		<div className="flex flex-1 items-center justify-center rounded-xl border border-dashed">
			<div className="flex max-w-md flex-col items-center gap-2 p-8 text-center">
				<InboxIcon className="size-10 text-muted-foreground/50" />
				<h2 className="text-lg font-medium">{title}</h2>
				<p className="text-sm text-muted-foreground">{description}</p>
			</div>
		</div>
	);
}

function LoadingSkeleton() {
	return (
		<div className="rounded-lg border p-4">
			<div className="space-y-3">
				{Array.from({ length: 5 }).map((_, i) => (
					<div
						key={`skeleton-${i.toString()}`}
						className="flex items-center gap-4"
					>
						<Skeleton className="h-4 w-28" />
						<Skeleton className="h-4 w-24" />
						<Skeleton className="h-5 w-16" />
						<Skeleton className="h-4 w-40" />
						<Skeleton className="h-4 w-32" />
					</div>
				))}
			</div>
		</div>
	);
}
