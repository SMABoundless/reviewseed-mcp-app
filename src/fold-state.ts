// Whether a panel starts folded to one strip, and remembering which ones the
// reader opened. Ported from the OpenAlex MCP app's fold-state.ts.

/**
 * Panels that start open whatever the setting. reviewseed_open exists to show
 * the workspace, so folding it would only add a click.
 */
const ALWAYS_OPEN = new Set(["reviewseed_open"]);

/**
 * True when the panel a tool call made should start open. The server writes
 * the installation's choice on the page as data-views-start; without it,
 * panels start folded. With no tool name there is no host conversation to
 * keep tidy, so the panel starts open.
 */
export function startsOpen(toolName: string | undefined, setting: string | undefined): boolean {
  return !toolName || ALWAYS_OPEN.has(toolName) || setting === "open";
}

const STORE = "reviewseed-view-folds";
/** Enough for a long conversation; older entries are dropped first. */
export const MAX_REMEMBERED = 200;

/**
 * Names one tool call, so its panel can be found again after the host reloads
 * it. null when the host does not say which call made the panel: then nothing
 * is remembered, since two panels could be mistaken for each other.
 */
export function foldKey(toolName: string, callId: unknown): string | null {
  if (typeof callId !== "string" && typeof callId !== "number") return null;
  return `${toolName}|${callId}`;
}

/** Adds or replaces one entry, newest last, dropping the oldest past the limit. */
export function withFold(
  entries: Record<string, boolean>,
  key: string,
  open: boolean,
  max: number = MAX_REMEMBERED,
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(entries)) if (k !== key) next[k] = v;
  next[key] = open;
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) delete next[k];
  return next;
}

// A sandboxed frame may be refused storage altogether; then nothing is
// remembered and every panel simply starts in its default state.
function load(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORE) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** What the reader last chose for this panel; null when nothing is remembered. */
export function recallFold(key: string | null): boolean | null {
  if (!key) return null;
  const value = load()[key];
  return typeof value === "boolean" ? value : null;
}

export function rememberFold(key: string | null, open: boolean): void {
  if (!key) return;
  try {
    window.localStorage.setItem(STORE, JSON.stringify(withFold(load(), key, open)));
  } catch {
    // No storage: the choice lasts as long as the panel does
  }
}
