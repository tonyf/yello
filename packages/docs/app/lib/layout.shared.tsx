import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { appName } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="yello-wordmark">
          <strong>{appName}</strong>
          <span>Docs</span>
        </span>
      ),
    },
  };
}
