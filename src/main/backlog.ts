// Turns whatever the human hands the chief ("work through these", a pasted
// list, `gh issue list` output, issue links, or JSON from `gh issue list
// --json`) into tasks, so a backlog of thirty arrives as thirty tasks without
// the model retyping each one.

export type BacklogItem = {
  title: string;
  /** The GitHub issue it comes from, when there is one. */
  issue?: number;
  url?: string;
  /** More about the task: an issue's body, or lines indented under a list item. */
  body?: string;
};

/** `gh issue list` when piped: number, state, title, labels, updated, tab-separated. */
const GH_TSV = /^#?(?<issue>\d+)\t(?:OPEN|CLOSED)\t(?<title>[^\t]+)/u;
/** `gh issue list` in a terminal: "#123  Title  labels  about 1 day ago", columns two spaces apart. */
const GH_TABLE = /^#(?<issue>\d+)\s{2,}(?<rest>.+)$/u;
const COLUMN_GAP = /\s{2,}|\t/u;
/** gh's lines around the table, not tasks. */
const GH_CHROME =
  /^(?:showing \d+ of \d+|id\s+(?:state\s+)?title\b|no (?:open )?issues)/iu;
const ISSUE_URL =
  /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/(?<issue>\d+)\S*/u;
/** "- ", "* ", "• ", "1. ", "2) ", with an optional "[ ]" checkbox. */
const LIST_MARKER = /^(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/u;
/** "#12 Fix it", "#12: Fix it", "#12 - Fix it". */
const ISSUE_PREFIX = /^#(?<issue>\d+)\b[\s:.-]*/u;
const SEPARATORS = /^[\s:–-]+|[\s:–-]+$/gu;
const SPACES = /\s+/gu;
const TITLE_LIMIT = 200;

const clean = (text: string) =>
  text.replace(SPACES, " ").replace(SEPARATORS, "").slice(0, TITLE_LIMIT);

type JsonIssue = {
  title?: unknown;
  number?: unknown;
  url?: unknown;
  body?: unknown;
};

/** An array from `gh issue list --json number,title,body,url`, or of plain strings. */
function fromJson(text: string): BacklogItem[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) {
    return null;
  }
  return parsed.flatMap((entry: unknown): BacklogItem[] => {
    if (typeof entry === "string") {
      return entry.trim() ? [{ title: clean(entry) }] : [];
    }
    if (typeof entry !== "object" || entry === null) {
      return [];
    }
    const { title, number, url, body } = entry as JsonIssue;
    if (typeof title !== "string" || !title.trim()) {
      return [];
    }
    return [
      {
        title: clean(title),
        ...(typeof number === "number" ? { issue: number } : {}),
        ...(typeof url === "string" ? { url } : {}),
        ...(typeof body === "string" && body.trim()
          ? { body: body.trim() }
          : {}),
      },
    ];
  });
}

/** One line as a task, and whether it was marked as one (a list item, an issue). */
function fromLine(line: string): { item: BacklogItem; marked: boolean } | null {
  const tsv = GH_TSV.exec(line);
  if (tsv) {
    return {
      item: {
        title: clean(tsv.groups?.title ?? ""),
        issue: Number(tsv.groups?.issue),
      },
      marked: true,
    };
  }
  const table = GH_TABLE.exec(line);
  if (table) {
    const [title = ""] = (table.groups?.rest ?? "").split(COLUMN_GAP);
    return {
      item: { title: clean(title), issue: Number(table.groups?.issue) },
      marked: true,
    };
  }
  const listed = LIST_MARKER.test(line);
  let rest = line.replace(LIST_MARKER, "");
  const link = ISSUE_URL.exec(rest);
  let issue = link ? Number(link.groups?.issue) : undefined;
  if (link) {
    rest = rest.replace(link[0], " ");
  }
  const prefix = ISSUE_PREFIX.exec(rest);
  if (prefix) {
    issue ??= Number(prefix.groups?.issue);
    rest = rest.slice(prefix[0].length);
  }
  const title = clean(rest) || (issue ? `Issue #${issue}` : "");
  if (!title) {
    return null;
  }
  return {
    item: {
      title,
      ...(issue === undefined ? {} : { issue }),
      ...(link ? { url: link[0] } : {}),
    },
    marked: listed || issue !== undefined,
  };
}

/**
 * Reads a backlog. When some lines are marked as tasks (list items, issues),
 * unmarked ones are taken as headings or chatter and skipped, and lines
 * indented under an item add to it. Otherwise every line is a task. Repeats
 * (the same issue, or the same title) are dropped.
 */
export function parseBacklog(text: string): BacklogItem[] {
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    const items = fromJson(trimmed);
    if (items) {
      return dedupe(items);
    }
  }
  const parsed = text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => ({
      text: line.trim(),
      indent: line.length - line.trimStart().length,
      read: GH_CHROME.test(line.trim()) ? null : fromLine(line.trim()),
    }));
  const marked = parsed.filter(({ read }) => read?.marked);
  // Items sit at the shallowest indent of the marked lines; anything deeper belongs to the one above.
  const itemIndent = Math.min(...marked.map(({ indent }) => indent));
  const items: BacklogItem[] = [];
  for (const { text: line, indent, read } of parsed) {
    const previous = items.at(-1);
    if (marked.length > 0 && previous && indent > itemIndent) {
      previous.body = [previous.body, line].filter(Boolean).join("\n");
    } else if (read && (read.marked || marked.length === 0)) {
      items.push(read.item);
    }
  }
  return dedupe(items);
}

function dedupe(items: BacklogItem[]) {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key =
      item.issue === undefined ? item.title.toLowerCase() : `#${item.issue}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** What a task bot is told for a backlog item, with what the chief adds for every one. */
export function describeBacklogItem(item: BacklogItem, context?: string) {
  const issue = item.issue
    ? `This is issue #${item.issue}${item.url ? ` (${item.url})` : ""}. Read it first with \`gh issue view ${item.issue}\`, and put "Fixes #${item.issue}" in your pull request.`
    : "";
  return [item.title, item.body, issue, context?.trim()]
    .filter(Boolean)
    .join("\n\n");
}
