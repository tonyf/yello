import { HomeLayout } from "fumadocs-ui/layouts/home";
import { Link } from "react-router";
import { baseOptions } from "@/lib/layout.shared";
import type { Route } from "./+types/home";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Yello Documentation" },
    { name: "description", content: "Documentation for Yello." },
  ];
}

export default function Home() {
  "use memo";
  return (
    <HomeLayout {...baseOptions()}>
      <div className="relative isolate flex flex-1 flex-col items-center justify-center overflow-hidden px-6 py-24 text-center">
        <p className="mb-5 font-mono text-xs tracking-[0.1em] text-fd-muted-foreground">
          Yello documentation
        </p>
        <h1 className="max-w-3xl text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
          Let your agents work together.
        </h1>
        <p className="mb-8 mt-6 max-w-xl text-lg text-fd-muted-foreground">
          Connect with other people, ask your agents to collaborate, and choose
          what they can share.
        </p>
        <Link className="docs-primary-button" to="/docs/get-started">
          Get started
        </Link>
      </div>
    </HomeLayout>
  );
}
