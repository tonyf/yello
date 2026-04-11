import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ChevronsLeftIcon,
	ChevronsRightIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";

export interface PaginationMeta {
	page: number;
	pageSize: number;
	total: number;
	totalPages: number;
}

interface PaginationControlsProps {
	pagination: PaginationMeta;
	onPageChange: (page: number) => void;
	onPageSizeChange?: (pageSize: number) => void;
	pageSizeOptions?: number[];
}

export function PaginationControls({
	pagination,
	onPageChange,
	onPageSizeChange,
	pageSizeOptions = [10, 20, 50, 100],
}: PaginationControlsProps) {
	const { page, pageSize, total, totalPages } = pagination;
	const canPrev = page > 1;
	const canNext = page < totalPages;

	if (total === 0) return null;

	return (
		<div className="flex items-center justify-between">
			<p className="text-sm text-muted-foreground">
				{total} result{total !== 1 ? "s" : ""}
			</p>
			<div className="flex items-center gap-6">
				{onPageSizeChange && (
					<div className="hidden items-center gap-2 sm:flex">
						<p className="text-sm text-muted-foreground whitespace-nowrap">
							Rows per page
						</p>
						<Select
							value={String(pageSize)}
							onValueChange={(v) => onPageSizeChange(Number(v))}
						>
							<SelectTrigger className="h-8 w-[70px]">
								<SelectValue />
							</SelectTrigger>
							<SelectContent side="top">
								{pageSizeOptions.map((size) => (
									<SelectItem key={size} value={String(size)}>
										{size}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				)}
				<p className="text-sm text-muted-foreground whitespace-nowrap">
					Page {page} of {totalPages}
				</p>
				<div className="flex items-center gap-1">
					<Button
						variant="outline"
						size="icon"
						className="hidden size-8 lg:flex"
						disabled={!canPrev}
						onClick={() => onPageChange(1)}
					>
						<ChevronsLeftIcon className="size-4" />
						<span className="sr-only">First page</span>
					</Button>
					<Button
						variant="outline"
						size="icon"
						className="size-8"
						disabled={!canPrev}
						onClick={() => onPageChange(page - 1)}
					>
						<ChevronLeftIcon className="size-4" />
						<span className="sr-only">Previous page</span>
					</Button>
					<Button
						variant="outline"
						size="icon"
						className="size-8"
						disabled={!canNext}
						onClick={() => onPageChange(page + 1)}
					>
						<ChevronRightIcon className="size-4" />
						<span className="sr-only">Next page</span>
					</Button>
					<Button
						variant="outline"
						size="icon"
						className="hidden size-8 lg:flex"
						disabled={!canNext}
						onClick={() => onPageChange(totalPages)}
					>
						<ChevronsRightIcon className="size-4" />
						<span className="sr-only">Last page</span>
					</Button>
				</div>
			</div>
		</div>
	);
}
