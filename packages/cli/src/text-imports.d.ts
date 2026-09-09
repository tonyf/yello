declare module "*.md" {
	const text: string;
	export default text;
}

declare const YELLO_DISTRIBUTION: "npm" | "standalone" | undefined;
declare const YELLO_LIBC: "glibc" | "musl" | undefined;
