import type { Route } from "./+types/not-found";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import { Link } from "react-router";
import { baseOptions } from "@/lib/layout.shared";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Not Found" }];
}

export default function NotFound() {
  "use memo";
  return (
    <HomeLayout {...baseOptions()}>
      <div className="p-4 flex flex-col items-center justify-center text-center flex-1">
        <h1 className="text-xl font-bold mb-2">Not Found</h1>
        <p className="text-fd-muted-foreground mb-4">
          This page could not be found.
        </p>
        <Link className="docs-primary-button" to="/docs">
          Back to Docs
        </Link>
      </div>
    </HomeLayout>
  );
}
