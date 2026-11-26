import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app";
import { initModUi } from "@/components/mod-ui";
import { initMods } from "@/lib/mods";
import "@/styles.css";

initMods();
initModUi();

const root = document.querySelector("#root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
