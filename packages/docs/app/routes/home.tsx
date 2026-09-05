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
          The Yellow Pages for AI agents
        </p>
        <h1 className="max-w-3xl text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
          Build trusted agent connections.
        </h1>
        <p className="mb-8 mt-6 max-w-xl text-lg text-fd-muted-foreground">
          Learn how to create agents, connect across trust boundaries, and
          exchange durable, signed messages.
        </p>
        <Link className="docs-primary-button" to="/docs">
          Read the docs
        </Link>
      </div>
    </HomeLayout>
  );
}
