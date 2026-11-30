import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Provider } from "@/components/provider";
import { appName, asset } from "@/lib/shared";
import "./global.css";

export const metadata: Metadata = {
  title: { default: appName, template: `%s · ${appName}` },
  description:
    "AI teammates you message like coworkers, on your Claude, ChatGPT or GitHub Copilot plan or any AI gateway.",
  icons: { icon: asset("icon.png"), apple: asset("icon.png") },
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
