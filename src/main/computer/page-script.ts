// Scripts injected into a bot's screen. They run in the page, so they are plain
// JavaScript source rather than TypeScript (the main process has no DOM types).

export type PageSnapshot = {
  url: string;
  title: string;
  text: string;
  elements: {
    ref: string;
    role: string;
    name: string;
    value?: string;
    checked?: boolean;
    offscreen?: boolean;
  }[];
};

/** Tags every visible interactive element with `data-ngb-ref` and describes the page. */
export const SNAPSHOT_SCRIPT = `(() => {
  const MAX_ELEMENTS = 160;
  const MAX_TEXT = 7000;
  for (const el of document.querySelectorAll("[data-ngb-ref]")) el.removeAttribute("data-ngb-ref");

  const selector = [
    "a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary",
    "[role=button]", "[role=link]", "[role=checkbox]", "[role=radio]", "[role=tab]", "[role=menuitem]",
    "[role=option]", "[role=switch]", "[role=combobox]", "[role=textbox]", "[role=searchbox]",
    "[contenteditable=true]", "[contenteditable='']", "[onclick]", "[tabindex]:not([tabindex='-1'])",
  ].join(",");

  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.05;
  };
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const nameOf = (el) => {
    const labelled = el.getAttribute("aria-labelledby");
    const byId = labelled && document.getElementById(labelled);
    const label = el.labels && el.labels[0];
    return clean(
      el.getAttribute("aria-label") || (byId && byId.innerText) || (label && label.innerText) ||
      el.innerText || el.getAttribute("placeholder") || el.getAttribute("title") ||
      el.getAttribute("alt") || (el.querySelector("img[alt]") || {}).alt || el.getAttribute("name") || ""
    ).slice(0, 90);
  };
  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "select") return "select";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (["checkbox", "radio"].includes(type)) return type;
      if (["submit", "button", "reset", "image"].includes(type)) return "button";
      return type === "search" ? "searchbox" : "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return tag === "button" || tag === "summary" ? "button" : "clickable";
  };

  const height = window.innerHeight;
  const candidates = [...document.querySelectorAll(selector)].filter(visible);
  // Prefer what is on screen, then the rest of the page in document order.
  const onScreen = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < height; };
  candidates.sort((a, b) => Number(onScreen(b)) - Number(onScreen(a)));

  const elements = [];
  for (const el of candidates.slice(0, MAX_ELEMENTS)) {
    const ref = "e" + (elements.length + 1);
    el.setAttribute("data-ngb-ref", ref);
    const entry = { ref, role: roleOf(el), name: nameOf(el) };
    if ("value" in el && el.tagName !== "BUTTON" && typeof el.value === "string" && el.value) entry.value = el.value.slice(0, 120);
    if (el.type === "checkbox" || el.type === "radio") entry.checked = !!el.checked;
    if (!onScreen(el)) entry.offscreen = true;
    elements.push(entry);
  }

  return {
    url: location.href,
    title: document.title,
    text: clean(document.body ? document.body.innerText : "").slice(0, MAX_TEXT),
    elements,
  };
})()`;

/** Scrolls a tagged element into view and returns its center, or null when the ref is stale. */
export const locateScript = (ref: string) => `(() => {
  const el = document.querySelector('[data-ngb-ref="${ref.replace(/[^a-z0-9]/giu, "")}"]');
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`;

/** Selects the current contents of the focused field so typing replaces it. */
export const SELECT_FOCUSED_SCRIPT = `(() => {
  const el = document.activeElement;
  if (!el) return;
  if (typeof el.select === "function") el.select();
  else if (el.isContentEditable) document.execCommand("selectAll");
})()`;

/** Names the element under a point, used to describe what the user clicked while teaching. */
export const describePointScript = (x: number, y: number) => `(() => {
  const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
  if (!el) return "";
  const target = el.closest("a,button,input,select,textarea,[role],label,summary") || el;
  const text = (target.getAttribute("aria-label") || target.innerText || target.getAttribute("placeholder") || target.getAttribute("title") || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  return target.tagName.toLowerCase() + (text ? ' "' + text + '"' : "");
})()`;

export function formatSnapshot(snapshot: PageSnapshot): string {
  const lines = snapshot.elements.map((element) => {
    const parts = [`[${element.ref}] ${element.role} "${element.name}"`];
    if (element.value !== undefined) {
      parts.push(`value="${element.value}"`);
    }
    if (element.checked !== undefined) {
      parts.push(element.checked ? "(checked)" : "(unchecked)");
    }
    if (element.offscreen) {
      parts.push("(below the fold)");
    }
    return parts.join(" ");
  });
  return [
    `URL: ${snapshot.url}`,
    `Title: ${snapshot.title}`,
    "",
    "Page text:",
    snapshot.text || "(empty)",
    "",
    "Interactive elements (use the ref, e.g. e3):",
    lines.join("\n") || "(none)",
  ].join("\n");
}
