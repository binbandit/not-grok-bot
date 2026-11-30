"use client";
import { useStaticSearch } from "fumadocs-core/search/client";
import type { SharedProps } from "fumadocs-ui/components/dialog/search";
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
} from "fumadocs-ui/components/dialog/search";
import { asset } from "@/lib/shared";

// The index is exported as a file at build time (app/api/search/route.ts) and
// searched in the browser, since GitHub Pages has no server. Fumadocs only
// knows Vite's base path, so the site's is added here.
export default function DefaultSearchDialog(props: SharedProps) {
  const search = useStaticSearch({ from: asset("api/search") });
  return (
    <SearchDialog {...search} {...props}>
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList />
      </SearchDialogContent>
    </SearchDialog>
  );
}
