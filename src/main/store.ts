import { DatabaseSync } from "node:sqlite";
import { forKeeping } from "@/redact";
import type { Events } from "@/shared/api";
import { CLAUDE_BALANCED } from "@/shared/models";
import type { UsageEntry } from "@/shared/plans";
import type {
  ApprovalRule,
  Bot,
  Connector,
  Conversation,
  FormerBot,
  Item,
  Memory,
  Project,
  Routine,
  Settings,
  Skill,
} from "@/shared/types";

// Everything persists in one SQLite file. Entities are JSON documents keyed by
// collection; chat items get their own table because they are the bulk of the data.

type Collections = {
  bots: Bot;
  conversations: Conversation;
  routines: Routine;
  memories: Memory;
  skills: Skill;
  connectors: Connector;
  approvalRules: ApprovalRule;
  projects: Project;
  formerBots: FormerBot;
};
export type CollectionName = keyof Collections;

type Emit = <K extends keyof Events>(event: K, payload: Events[K]) => void;

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  userName: "",
  photo: "github",
  theme: "system",
  textSize: 1,
  gateway: {
    preset: "openai",
    baseURL: "https://api.openai.com/v1",
    model: "",
    vision: true,
    hasApiKey: false,
  },
  provider: "gateway",
  fallback: [],
  claude: { model: CLAUDE_BALANCED },
  codex: { model: "" },
  copilot: { model: "" },
  commandPolicy: "ask",
  keepAwake: true,
  hostSkills: [],
};

export const directConversationId = (botId: string) => `dm:${botId}`;

export function openStore(file: string, emit: Emit) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS docs (
      collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (collection, id)
    );
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS items_by_conversation ON items (conversation_id, created_at);
  `);
  // A message used to hold one reaction, always the human's; now everyone's are a list.
  db.exec(`
    UPDATE items SET data = json_remove(
      json_set(data, '$.reactions', json_array(json_object(
        'emoji', json_extract(data, '$.reaction'),
        'at', json_extract(data, '$.createdAt')
      ))),
      '$.reaction'
    ) WHERE json_extract(data, '$.reaction') IS NOT NULL;
  `);

  const kvGet = db.prepare("SELECT value FROM kv WHERE key = ?");
  const kvPut = db.prepare(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"
  );
  const docsAll = db.prepare(
    "SELECT data FROM docs WHERE collection = ? ORDER BY rowid"
  );
  const docGet = db.prepare(
    "SELECT data FROM docs WHERE collection = ? AND id = ?"
  );
  const docPut = db.prepare(
    "INSERT INTO docs (collection, id, data) VALUES (?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data"
  );
  const docDelete = db.prepare(
    "DELETE FROM docs WHERE collection = ? AND id = ?"
  );
  const itemsList = db.prepare(
    "SELECT data FROM items WHERE conversation_id = ? ORDER BY created_at, rowid"
  );
  const itemsRecent = db.prepare(
    "SELECT data FROM (SELECT data, created_at, rowid FROM items WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at, rowid"
  );
  // What bots read back: thoughts are only for the human, so they don't use up the window.
  const itemsHistory = db.prepare(
    "SELECT data FROM (SELECT data, created_at, rowid FROM items WHERE conversation_id = ? AND json_extract(data, '$.kind') != 'thoughts' ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at, rowid"
  );
  const itemGet = db.prepare("SELECT data FROM items WHERE id = ?");
  const itemPut = db.prepare(
    "INSERT INTO items (id, conversation_id, created_at, data) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data"
  );
  const itemDelete = db.prepare(
    "DELETE FROM items WHERE id = ? AND conversation_id = ?"
  );
  const itemsDeleteConversation = db.prepare(
    "DELETE FROM items WHERE conversation_id = ? RETURNING id"
  );
  // Approvals, takeovers and streaming text that a previous session never finished.
  const itemsUnfinished = db.prepare(
    "SELECT data FROM items WHERE json_extract(data, '$.status') = 'pending' OR json_extract(data, '$.streaming') = 1"
  );
  // Only messages: wordy thoughts (and events) would crowd them out of the limit.
  const itemsSearch = db.prepare(
    "SELECT data FROM items WHERE json_extract(data, '$.kind') IN ('user', 'bot') AND json_extract(data, '$.text') LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 40"
  );

  // Usage adds up per day, provider and bot, so a busy team's thousands of
  // turns a day stay a few hundred rows.
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage (
      day TEXT NOT NULL, provider TEXT NOT NULL, bot_id TEXT NOT NULL, project_id TEXT,
      turns INTEGER NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
      premium_requests REAL NOT NULL,
      PRIMARY KEY (day, provider, bot_id)
    );
  `);
  const usageAdd = db.prepare(`
    INSERT INTO usage (day, provider, bot_id, project_id, turns, input_tokens, output_tokens, premium_requests)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (day, provider, bot_id) DO UPDATE SET
      project_id = excluded.project_id,
      turns = turns + excluded.turns,
      input_tokens = input_tokens + excluded.input_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      premium_requests = premium_requests + excluded.premium_requests
  `);
  const usageOn = db.prepare(
    "SELECT day, provider, bot_id AS botId, project_id AS projectId, turns, input_tokens AS inputTokens, output_tokens AS outputTokens, premium_requests AS premiumRequests FROM usage WHERE day = ?"
  );
  const usagePrune = db.prepare("DELETE FROM usage WHERE day < ?");

  const parse = <T>(row: unknown) =>
    JSON.parse((row as { data: string }).data) as T;

  function collection<K extends CollectionName>(name: K) {
    type Doc = Collections[K];
    const all = () => docsAll.all(name).map((row) => parse<Doc>(row));
    const changed = () => emit("snapshot", { [name]: all() });
    return {
      all,
      get: (id: string): Doc | undefined => {
        const row = docGet.get(name, id);
        return row ? parse<Doc>(row) : undefined;
      },
      put: (doc: Doc) => {
        docPut.run(name, doc.id, JSON.stringify(doc));
        changed();
        return doc;
      },
      delete: (id: string) => {
        docDelete.run(name, id);
        changed();
      },
    };
  }

  const items = {
    list: (conversationId: string) =>
      itemsList.all(conversationId).map((row) => parse<Item>(row)),
    recent: (conversationId: string, limit: number) =>
      itemsRecent.all(conversationId, limit).map((row) => parse<Item>(row)),
    /** The latest items a bot's history is built from, oldest first: all but thoughts. */
    history: (conversationId: string, limit: number) =>
      itemsHistory.all(conversationId, limit).map((row) => parse<Item>(row)),
    get: (id: string) => {
      const row = itemGet.get(id);
      return row ? parse<Item>(row) : undefined;
    },
    put: <T extends Item>(item: T) => {
      const kept = forKeeping(item);
      itemPut.run(
        kept.id,
        kept.conversationId,
        kept.createdAt,
        JSON.stringify(kept)
      );
      emit("items", { conversationId: kept.conversationId, upserts: [kept] });
      return item;
    },
    /** Streaming text updates go to the renderer often but to disk only when asked. */
    broadcast: (item: Item) =>
      emit("items", { conversationId: item.conversationId, upserts: [item] }),
    remove: (conversationId: string, ids: readonly string[]) => {
      if (ids.length === 0) {
        return;
      }
      for (const id of ids) {
        itemDelete.run(id, conversationId);
      }
      emit("items", { conversationId, upserts: [], removed: [...ids] });
    },
    /** Deletes every item in a chat, and says which, so a window showing it empties too. */
    deleteConversation: (conversationId: string) => {
      const removed = itemsDeleteConversation
        .all(conversationId)
        .map((row) => (row as { id: string }).id);
      if (removed.length > 0) {
        emit("items", { conversationId, upserts: [], removed });
      }
    },
    unfinished: () => itemsUnfinished.all().map((row) => parse<Item>(row)),
    search: (query: string) => {
      const escaped = query.replace(/[\\%_]/gu, (c) => `\\${c}`);
      return itemsSearch.all(`%${escaped}%`).map((row) => parse<Item>(row));
    },
  };

  return {
    settings(): Settings {
      const row = kvGet.get("settings") as { value: string } | undefined;
      const saved = row ? (JSON.parse(row.value) as Partial<Settings>) : {};
      return {
        ...DEFAULT_SETTINGS,
        ...saved,
        gateway: { ...DEFAULT_SETTINGS.gateway, ...saved.gateway },
        claude: { ...DEFAULT_SETTINGS.claude, ...saved.claude },
        codex: { ...DEFAULT_SETTINGS.codex, ...saved.codex },
        copilot: { ...DEFAULT_SETTINGS.copilot, ...saved.copilot },
      };
    },
    saveSettings(settings: Settings) {
      kvPut.run("settings", JSON.stringify(settings));
      emit("snapshot", { settings });
    },
    secret(key: string): string | undefined {
      const row = kvGet.get(`secret:${key}`) as { value: string } | undefined;
      return row?.value;
    },
    saveSecret(key: string, value: string) {
      kvPut.run(`secret:${key}`, value);
    },
    /** Small bits of the app's own state, kept as JSON (such as unfinished jobs). */
    readState<T>(key: string): T | undefined {
      const row = kvGet.get(`state:${key}`) as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as T) : undefined;
    },
    writeState(key: string, value: unknown) {
      kvPut.run(`state:${key}`, JSON.stringify(value));
    },
    usage: {
      add: (entry: UsageEntry) =>
        usageAdd.run(
          entry.day,
          entry.provider,
          entry.botId,
          entry.projectId,
          entry.turns,
          entry.inputTokens,
          entry.outputTokens,
          entry.premiumRequests
        ),
      on: (day: string) => usageOn.all(day) as UsageEntry[],
      /** Forgets days before `day`. */
      prune: (day: string) => usagePrune.run(day),
    },
    /** Closes the file for good (all data is about to be deleted). */
    close() {
      db.close();
    },
    bots: collection("bots"),
    conversations: collection("conversations"),
    routines: collection("routines"),
    memories: collection("memories"),
    skills: collection("skills"),
    connectors: collection("connectors"),
    approvalRules: collection("approvalRules"),
    projects: collection("projects"),
    formerBots: collection("formerBots"),
    items,
  };
}

export type Store = ReturnType<typeof openStore>;
