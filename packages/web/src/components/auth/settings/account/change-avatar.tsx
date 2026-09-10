import { useAuth } from "@better-auth-ui/react";
import { LoaderIcon, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactCrop, { type Crop, centerCrop, convertToPixelCrop, makeAspectCrop } from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";
import { toast } from "sonner";
import { UserAvatar } from "@/components/auth/user/user-avatar";
import { Button, buttonVariants } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { cropImageToAvatar } from "@/lib/avatar-crop";
import { cn } from "@/lib/utils";

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export type ChangeAvatarProps = { className?: string };

function centeredSquare(width: number, height: number): Crop {
	return centerCrop(makeAspectCrop({ unit: "%", width: 90 }, 1, width, height), width, height);
}

export function ChangeAvatar({ className }: ChangeAvatarProps) {
	const { localization } = useAuth();
	const { data: session } = authClient.useSession();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const imageRef = useRef<HTMLImageElement>(null);
	const [sourceUrl, setSourceUrl] = useState<string | null>(null);
	const [crop, setCrop] = useState<Crop>();
	const [isUploading, setIsUploading] = useState(false);
	const [isDeleting, setIsDeleting] = useState(false);

	useEffect(() => {
		return () => {
			if (sourceUrl) URL.revokeObjectURL(sourceUrl);
		};
	}, [sourceUrl]);

	const isPending = isUploading || isDeleting;

	function closeEditor() {
		setSourceUrl(null);
		setCrop(undefined);

		if (fileInputRef.current) fileInputRef.current.value = "";
	}

	function selectFile(file: File | undefined) {
		if (!file) return;

		if (!ACCEPTED_TYPES.has(file.type)) {
			toast.error("Choose a JPEG, PNG, or WebP image");

			return;
		}

		if (file.size > MAX_SOURCE_BYTES) {
			toast.error("Choose an image smaller than 10 MB");

			return;
		}

		setSourceUrl(URL.createObjectURL(file));
	}

	async function saveCrop() {
		const element = imageRef.current;

		if (!element || !crop?.width || !crop.height) return;
		setIsUploading(true);

		try {
			const pixels = convertToPixelCrop(crop, element.width, element.height);
			const blob = await cropImageToAvatar(element, pixels);

			const { error } = await authClient.avatar.upload({
				image: new File([blob], "avatar.webp", { type: "image/webp" }),
			});

			if (error) throw new Error(error.message ?? "Failed to update profile image");
			closeEditor();
			toast.success(localization.settings.avatarChangedSuccess);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to update profile image");
		} finally {
			setIsUploading(false);
		}
	}

	async function handleDelete() {
		setIsDeleting(true);

		try {
			const { error } = await authClient.avatar.remove();

			if (error) throw new Error(error.message ?? "Failed to remove profile image");
			toast.success(localization.settings.avatarDeletedSuccess);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to remove profile image");
		} finally {
			setIsDeleting(false);
		}
	}

	return (
		<Field className={className}>
			<FieldLabel>{localization.settings.avatar}</FieldLabel>
			<input
				ref={fileInputRef}
				type="file"
				accept="image/jpeg,image/png,image/webp"
				className="hidden"
				onChange={(event) => selectFile(event.target.files?.[0])}
			/>
			<div className="flex items-center gap-4">
				<Button
					type="button"
					variant="ghost"
					className="h-auto w-auto rounded-full p-0"
					disabled={isPending}
					onClick={() => fileInputRef.current?.click()}
				>
					<UserAvatar className="size-12" isPending={isPending} />
				</Button>
				<DropdownMenu>
					<DropdownMenuTrigger
						className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}
						disabled={!session || isPending}
					>
						{isPending && <Spinner />}
						{localization.settings.changeAvatar}
					</DropdownMenuTrigger>
					<DropdownMenuContent className="min-w-fit">
						<DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
							<Upload className="text-muted-foreground" />
							{localization.settings.uploadAvatar}
						</DropdownMenuItem>
						<DropdownMenuItem variant="destructive" disabled={!session?.user.image} onClick={handleDelete}>
							<Trash2 />
							{localization.settings.deleteAvatar}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>

			<Dialog open={Boolean(sourceUrl)} onOpenChange={(open) => !open && !isUploading && closeEditor()}>
				<DialogContent className="sm:max-w-xl">
					<DialogHeader>
						<DialogTitle>Crop profile image</DialogTitle>
						<DialogDescription>Choose the square area that will appear across Yello.</DialogDescription>
					</DialogHeader>
					{sourceUrl && (
						<div className="flex max-h-[60vh] justify-center overflow-auto rounded-md bg-muted p-2">
							<ReactCrop crop={crop} onChange={setCrop} aspect={1} keepSelection>
								<img
									ref={imageRef}
									src={sourceUrl}
									alt="Crop preview"
									className="max-h-[55vh]"
									onLoad={(event) =>
										setCrop(centeredSquare(event.currentTarget.width, event.currentTarget.height))
									}
								/>
							</ReactCrop>
						</div>
					)}
					<DialogFooter>
						<Button type="button" variant="outline" disabled={isUploading} onClick={closeEditor}>
							Cancel
						</Button>
						<Button type="button" disabled={isUploading || !crop?.width} onClick={saveCrop}>
							{isUploading && <LoaderIcon data-icon="inline-start" className="animate-spin" />}
							Save image
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</Field>
	);
}
