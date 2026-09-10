import { CameraIcon, LoaderIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactCrop, { type Crop, centerCrop, convertToPixelCrop, makeAspectCrop } from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { cropImageToAvatar } from "@/lib/avatar-crop";

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function initials(name: string) {
	return name
		.split(" ")
		.map((part) => part[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

function centeredSquare(width: number, height: number): Crop {
	return centerCrop(makeAspectCrop({ unit: "%", width: 90 }, 1, width, height), width, height);
}

export function ProfileImageEditor({
	name,
	image,
	onUpload,
	onRemove,
}: {
	name: string;
	image: string | null | undefined;
	onUpload: (blob: Blob) => Promise<void>;
	onRemove: () => Promise<void>;
}) {
	const inputRef = useRef<HTMLInputElement>(null);
	const imageRef = useRef<HTMLImageElement>(null);
	const [sourceUrl, setSourceUrl] = useState<string | null>(null);
	const [crop, setCrop] = useState<Crop>();
	const [saving, setSaving] = useState(false);
	const [removing, setRemoving] = useState(false);

	useEffect(() => {
		return () => {
			if (sourceUrl) URL.revokeObjectURL(sourceUrl);
		};
	}, [sourceUrl]);

	function closeEditor() {
		setSourceUrl(null);
		setCrop(undefined);

		if (inputRef.current) inputRef.current.value = "";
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
		setSaving(true);

		try {
			const pixels = convertToPixelCrop(crop, element.width, element.height);
			await onUpload(await cropImageToAvatar(element, pixels));
			closeEditor();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to update profile image");
		} finally {
			setSaving(false);
		}
	}

	async function removeImage() {
		setRemoving(true);

		try {
			await onRemove();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to remove profile image");
		} finally {
			setRemoving(false);
		}
	}

	return (
		<>
			<div className="flex items-center gap-4">
				<Avatar className="size-16 rounded-md after:rounded-md">
					{image && <AvatarImage src={image} alt={name} className="rounded-md" />}
					<AvatarFallback className="rounded-md text-lg">{initials(name)}</AvatarFallback>
				</Avatar>
				<div className="flex flex-wrap gap-2">
					<input
						ref={inputRef}
						type="file"
						accept="image/jpeg,image/png,image/webp"
						className="sr-only"
						onChange={(event) => selectFile(event.target.files?.[0])}
					/>
					<Button type="button" variant="outline" onClick={() => inputRef.current?.click()}>
						<CameraIcon data-icon="inline-start" />
						{image ? "Change image" : "Add image"}
					</Button>
					{image && (
						<Button type="button" variant="ghost" disabled={removing} onClick={removeImage}>
							{removing ? (
								<LoaderIcon data-icon="inline-start" className="animate-spin" />
							) : (
								<Trash2Icon data-icon="inline-start" />
							)}
							Remove
						</Button>
					)}
				</div>
			</div>

			<Dialog open={Boolean(sourceUrl)} onOpenChange={(open) => !open && !saving && closeEditor()}>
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
						<Button type="button" variant="outline" disabled={saving} onClick={closeEditor}>
							Cancel
						</Button>
						<Button type="button" disabled={saving || !crop?.width} onClick={saveCrop}>
							{saving && <LoaderIcon data-icon="inline-start" className="animate-spin" />}
							Save image
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
