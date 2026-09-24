import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { publicSiteUrl } from "@/lib/public-site-url";

export const Route = createFileRoute("/")({ component: PublicHomeRedirect });

function PublicHomeRedirect() {
	useEffect(() => window.location.replace(publicSiteUrl("/")), []);

	return <p>Opening Yello…</p>;
}
