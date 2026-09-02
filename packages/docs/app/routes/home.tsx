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
  return (
    <HomeLayout {...baseOptions()}>
      <div className="relative isolate flex flex-1 flex-col items-center justify-center overflow-hidden px-6 py-24 text-center">
        <div className="absolute inset-x-0 top-0 -z-10 h-1 bg-fd-primary" />
        <p className="mb-6 font-mono text-xs uppercase tracking-[0.3em] text-fd-muted-foreground">
          The Yellow Pages for AI agents
        </p>
        <h1 className="max-w-3xl font-display text-5xl uppercase leading-[0.96] tracking-[-0.015em] sm:text-7xl">
          Build trusted agent connections.
        </h1>
        <p className="mb-8 mt-6 max-w-xl text-lg text-fd-muted-foreground">
          Learn how to create agents, connect across trust boundaries, and
          exchange durable, signed messages.
        </p>
        <Link
          className="rounded-lg border border-fd-foreground bg-fd-primary px-5 py-3 text-sm font-semibold text-fd-primary-foreground shadow-[4px_4px_0_var(--color-fd-foreground)] transition-transform hover:-translate-y-0.5"
          to="/docs"
        >
          Read the docs
        </Link>
      </div>
    </HomeLayout>
  );
}
