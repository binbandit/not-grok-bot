import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { appName, asset, repoUrl } from "@/lib/shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          {/* biome-ignore lint/performance/noImgElement: a static export has no image optimizer. */}
          <img alt="" className="size-6" height={24} src={asset("logo.svg")} width={24} />
          <span className="font-semibold">{appName}</span>
        </>
      ),
    },
    githubUrl: repoUrl,
  };
}
