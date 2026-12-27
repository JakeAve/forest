import { z } from "zod";
import type { Procs, Repo, Worktree } from "./types.ts";

export function parseWorktreeList(porcelain: string) {
  const wts: { path: string; head: string; branch: string }[] = [];
  for (const block of porcelain.trim().split("\n\n")) {
    let path = "", head = "", branch = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice(9);
      else if (line.startsWith("HEAD ")) head = line.slice(5);
      else if (line.startsWith("branch ")) {
        branch = line.slice(7).replace("refs/heads/", "");
      } else if (line === "detached") branch = "(detached)";
    }
    if (path) wts.push({ path, head, branch });
  }
  return wts;
}

// status --porcelain=v2 -z: entries are NUL-separated; a "2 " (rename) entry
// consumes one extra NUL field (the original path)
export function parseStatus(z: string) {
  const toks = z.split("\0").filter(Boolean);
  const raw: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    raw.push(toks[i]);
    if (toks[i].startsWith("2 ")) i++;
  }
  const entries = raw.map((e) => {
    if (e.startsWith("? ")) return { xy: "??", path: e.slice(2) };
    const t = e.split(" ");
    return { xy: t[1], path: t.slice(e.startsWith("2 ") ? 9 : 8).join(" ") };
  });
  const untracked = entries.filter((e) => e.xy === "??").map((e) => e.path);
  return { dirty: entries.length, untracked, entries };
}

// split `git diff` output into per-hunk patches that `git apply` accepts
export function parseDiffHunks(diff: string) {
  const lines = diff.split("\n");
  const at = lines.findIndex((l) => l.startsWith("@@"));
  if (at < 0) return [];
  const fileHeader = lines.slice(0, at).join("\n");
  const hunks: { header: string; startB: number; patch: string }[] = [];
  let cur: string[] | null = null;
  const flush = () => {
    if (!cur) return;
    const header = cur[0];
    const startB = Number(header.match(/\+(\d+)/)?.[1] ?? 1);
    hunks.push({
      header,
      startB,
      patch: fileHeader + "\n" + cur.join("\n") + "\n",
    });
  };
  for (const l of lines.slice(at)) {
    if (l.startsWith("@@")) {
      flush();
      cur = [l];
    } else if (cur && l !== "") cur.push(l);
  }
  flush();
  return hunks;
}

function fieldLines(
  s: string,
  onPid: (pid: string) => void,
  onName: (n: string) => void,
  onCmd?: (c: string) => void,
) {
  for (const line of s.split("\n")) {
    if (line[0] === "p") onPid(line.slice(1));
    else if (line[0] === "n") onName(line.slice(1));
    else if (line[0] === "c") onCmd?.(line.slice(1));
  }
}

export function parseLsofPidPorts(net: string): Map<string, number[]> {
  const byPid = new Map<string, number[]>();
  let pid = "";
  fieldLines(net, (p) => (pid = p), (n) => {
    const port = Number(n.slice(n.lastIndexOf(":") + 1));
    if (port) byPid.set(pid, [...(byPid.get(pid) ?? []), port]);
  });
  return byPid;
}

export type PsRow = {
  ppid: number;
  up: number;
  cpu: number;
  rss: number;
  args: string;
};

const etimeSecs = (s: string) => {
  const [d, t] = s.includes("-") ? s.split("-") : ["0", s];
  const [ss = 0, mm = 0, hh = 0] = t.split(":").map(Number).reverse();
  return ((Number(d) * 24 + hh) * 60 + mm) * 60 + ss;
};

// ps -axo pid=,ppid=,etime=,%cpu=,rss=,args=
export function parsePs(out: string): Map<number, PsRow> {
  const rows = new Map<number, PsRow>();
  for (const l of out.split("\n")) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.+)$/);
    if (m) {
      rows.set(Number(m[1]), {
        ppid: Number(m[2]),
        up: etimeSecs(m[3]),
        cpu: Number(m[4]),
        rss: Number(m[5]),
        args: m[6].slice(0, 500),
      });
    }
  }
  return rows;
}

const label = (args: string) =>
  args.split(" ").map((t) =>
    t.startsWith("/") ? t.slice(t.lastIndexOf("/") + 1) : t
  )
    .join(" ");

export type ProcRules = {
  skip: ReadonlySet<string>;
  agents: ReadonlySet<string>;
  shells: ReadonlySet<string>;
};

// Every process by cwd. A listener always shows. A portless one is hidden when
// its name is in skip or an agent is its ancestor with no shell between (an
// MCP server, not a command someone ran), and a parent whose only visible
// child shares its cwd folds into that child.
export function procsByCwd(
  byPid: Map<string, number[]>,
  cwds: string,
  ps: Map<number, PsRow>,
  now: number,
  rules: ProcRules,
): Map<string, Procs> {
  const found: { pid: number; command: string; cwd: string }[] = [];
  const cmds = new Map<number, string>();
  let pid = "";
  let command = "";
  fieldLines(cwds, (p) => (pid = p), (cwd) => {
    cmds.set(Number(pid), command);
    found.push({ pid: Number(pid), command, cwd });
  }, (c) => (command = c));

  const underAgent = (p: number) => {
    for (let a = ps.get(p)?.ppid ?? 0; a > 1; a = ps.get(a)?.ppid ?? 0) {
      const c = cmds.get(a) ?? "";
      if (rules.shells.has(c)) return false;
      if (rules.agents.has(c)) return true;
    }
    return false;
  };

  const byCwd = new Map<string, Procs>();
  for (const f of found) {
    const ports = [...new Set(byPid.get(String(f.pid)))].sort((a, b) => a - b);
    if (!ports.length && (rules.skip.has(f.command) || underAgent(f.pid))) {
      continue;
    }
    const r = ps.get(f.pid);
    const args = r?.args ?? f.command;
    byCwd.set(f.cwd, [...(byCwd.get(f.cwd) ?? []), {
      pid: f.pid,
      command: label(args),
      args,
      ports,
      since: now - (r?.up ?? 0) * 1000,
      cpu: Math.round(r?.cpu ?? 0),
      mb: Math.round((r?.rss ?? 0) / 5120) * 5,
    }]);
  }
  for (const [cwd, list] of byCwd) {
    const kids = new Map<number, number>();
    for (const p of list) {
      const pp = ps.get(p.pid)?.ppid ?? 0;
      kids.set(pp, (kids.get(pp) ?? 0) + 1);
    }
    byCwd.set(cwd, list.filter((p) => p.ports.length || kids.get(p.pid) !== 1));
  }
  return byCwd;
}

// How sure we are a session made a worktree, given its place in the list
// (earliest mention first) and whether it worked inside.
export const sessionTag = (i: number, n: number, deep: boolean) =>
  n < 2 ? "" : i === 0 ? "created" : deep ? "worked here" : "mentioned";

export function ownerWorktree(
  cwd: string,
  paths: string[],
): string | undefined {
  return paths
    .filter((p) => cwd === p || cwd.startsWith(p + "/"))
    .sort((a, b) => b.length - a.length)[0];
}

// A zero threshold is worse than the default: watchStormRate 0 makes the first
// event a storm and the exit condition unreachable (the watcher never comes
// back), watchHotThreshold 0 puts every repo in permanent backoff. *Ms keys
// have their own floor below.
const MIN_SETTING: Record<string, number> = {
  watchStormRate: 1,
  watchHotThreshold: 1,
};

export function coerceSettings(
  defaults: Record<string, unknown>,
  body: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, d] of Object.entries(defaults)) {
    if (!(k in body)) continue;
    const v = body[k];
    if (typeof d === "number") {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n)) {
        out[k] = Math.max(k.endsWith("Ms") ? 250 : MIN_SETTING[k] ?? 0, n);
      }
    } else if (typeof d === "string") {
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    } else if (typeof d === "boolean") {
      if (typeof v === "boolean") out[k] = v;
    } else if (Array.isArray(d)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((s) => typeof s === "string" && s.trim())
          .map((s) => s.trim());
      }
    } else if (v && typeof v === "object") {
      out[k] = Object.fromEntries(
        Object.entries(v).filter(([, s]) => typeof s === "string" && s.trim())
          .map(([n, s]) => [n, (s as string).trim()]),
      );
    }
  }
  return out;
}

export const shQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

export function fillCommand(
  tpl: string,
  vars: Record<string, string>,
): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
}

// Jira, Linear and Shipyard keys (ROM-123, lower-cased in branch names too) and
// GitHub issue numbers (#123). A `#` after a word or a `/` is not an issue.
const TICKET_RE = /\b([A-Z][A-Z0-9]+-\d+)\b|(?<![\w/])#(\d+)\b/i;

export type TicketInfo = {
  title: string;
  status: string;
  category: "todo" | "doing" | "done" | "canceled" | null;
  assignee: string | null;
  actions: string[];
};
export type Ticket = { key: string; url: string; info?: TicketInfo | null };

// Jira statusCategory, Linear state.type, GitHub and Shipyard states.
const CATEGORY: Record<string, TicketInfo["category"]> = {
  new: "todo",
  todo: "todo",
  backlog: "todo",
  triage: "todo",
  unstarted: "todo",
  open: "todo",
  indeterminate: "doing",
  started: "doing",
  in_progress: "doing",
  in_review: "doing",
  done: "done",
  completed: "done",
  closed: "done",
  merged: "done",
  canceled: "canceled",
  cancelled: "canceled",
};

/** A ticket command's stdout, reduced to known string fields: it is
 *  untrusted, so nothing else reaches the snapshot. */
export function ticketInfo(out: string): TicketInfo | null {
  let j;
  try {
    j = JSON.parse(out);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object") return null;
  const s = (v: unknown, n: number) =>
    typeof v === "string" ? v.slice(0, n) : "";
  const status = s(j.status, 60).replace(/_/g, " ");
  const actions = Array.isArray(j.actions) ? j.actions : [];
  return {
    title: s(j.title, 300),
    status,
    category: CATEGORY[s(j.category ?? j.status, 30).toLowerCase()] ?? null,
    assignee: s(j.assignee, 80) || null,
    // passed back to the command as $2, so only plain status words
    actions: [
      ...new Set<string>(
        actions.filter((a: unknown): a is string =>
          typeof a === "string" && /^[\w -]{1,40}$/.test(a) &&
          a.replace(/_/g, " ").toLowerCase() !== status.toLowerCase()
        ),
      ),
    ].slice(0, 8),
  };
}

/** The action that closes a ticket: the first whose word maps to done. */
export const doneAction = (info: TicketInfo) =>
  info.actions.find((a) =>
    CATEGORY[a.toLowerCase().replace(/ /g, "_")] === "done"
  ) ?? null;

/** First ticket key in `texts`: `#n` links to the repo's own issues, a tracker
 *  key through `tpl` ({key}), or stays unlinked rather than guess a tracker.
 *  ponytail: `utf-8` or `v2-3` in a branch would read as a key; narrow TICKET_RE
 *  if that bites. */
export function ticketFor(
  tpl: string | undefined,
  webUrl: string | null | undefined,
  ...texts: (string | null | undefined)[]
): Ticket | null {
  for (const t of texts) {
    const m = t?.match(TICKET_RE);
    if (!m) continue;
    if (m[2]) {
      return webUrl
        ? { key: `#${m[2]}`, url: `${webUrl}/issues/${m[2]}` }
        : null;
    }
    const key = m[1].toUpperCase();
    return tpl ? { key, url: fillCommand(tpl, { key }) } : null;
  }
  return null;
}

export function settingsOverrides(
  defaults: Record<string, unknown>,
  settings: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).filter(([k, v]) =>
      JSON.stringify(v) !== JSON.stringify(defaults[k])
    ),
  );
}

export function removeSummary(total: number, failed: string[]): string {
  const ok = total - failed.length;
  const n = (c: number) => `${c} worktree${c === 1 ? "" : "s"}`;
  if (!failed.length) return `removed ${n(ok)}`;
  return `${ok ? `removed ${n(ok)} · ` : ""}couldn't remove ${
    n(failed.length)
  }: ${failed.join(", ")}`;
}

export function clampMenu(
  x: number,
  y: number,
  w: number,
  h: number,
  vw: number,
  vh: number,
  pad = 4,
) {
  const fit = (p: number, size: number, limit: number) =>
    Math.max(
      pad,
      p + size + pad <= limit ? p : Math.min(p - size, limit - size - pad),
    );
  return { x: fit(x, w, vw), y: fit(y, h, vh) };
}

export function discardPrompt(path: string, untracked: boolean): string {
  return untracked
    ? `delete ${path}? it is untracked, so git cannot bring it back`
    : `discard changes to ${path}?`;
}

export function remoteWebUrl(url: string): string | null {
  const u = url.trim().replace(/\.git$/, "");
  const m = u.match(/^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+)[/:](.+)$/);
  return m && m[2].includes("/") ? `https://${m[1]}/${m[2]}` : null;
}

/** The real host from `ssh -G <alias>` output. */
export const sshHostName = (out: string): string | null =>
  out.match(/^hostname (\S+)$/m)?.[1] ?? null;

export function trimSeps<T>(items: (T | "-")[]): (T | "-")[] {
  const out = items.filter((it, i, a) =>
    it !== "-" || (i > 0 && a[i - 1] !== "-")
  );
  if (out[0] === "-") out.shift();
  if (out.at(-1) === "-") out.pop();
  return out;
}

/** Promise.all with at most `limit` in flight. Same order, same rejection. */
export async function pool<T, R>(
  limit: number,
  items: T[],
  fn: (item: T, i: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker),
  );
  return out;
}

// pool's bound, shared across callers that start at different times
export function limiter(n: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active < n) active++;
    else await new Promise<void>((r) => waiting.push(r));
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

// ---- fs-watch classifier ----

// gitignored everywhere here, so they can never change a value Forest shows.
// This list is the primary flood defense; it is a string scan, no syscall.
const IGNORE_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".venv",
  "__pycache__",
  ".direnv",
  ".cache",
]);
const IGNORE_FILE = /^(\.DS_Store|\.#.*|.*~|.*\.swp)$/;

export type WatchBucket = "ignore" | "refs" | "index" | "worktree" | "unknown";

/**
 * Bucket one fs event path. Pure string work, no syscalls — every event pays
 * for this, so nothing here may touch the disk.
 *
 * `owners` maps every known repo *and* worktree path to its repo path (a
 * repo's primary worktree path is the repo path, so `knownWorktrees` is
 * exactly this map). Longest matching prefix wins, so a nested repo beats the
 * repo it sits inside.
 *
 * Returns the owning worktree as well as its repo: one changed file only
 * invalidates that worktree, and a repo with 29 of them costs 148 git calls to
 * recompute whole against 7 for one worktree.
 *
 * A directory event — FSEvents coalesces bursts into the parent dir — is just
 * a path under a repo, so it dirties that repo like anything else. There is no
 * "no file matched" outcome.
 *
 * ponytail: re-sorts `owners` per event (O(n log n), n≈250). Hoist a sorted
 * array if the event rate ever makes that show up.
 */
export function classifyPath(
  path: string,
  rootArg: string,
  owners: Map<string, string>,
): { bucket: WatchBucket; repo: string | null; wt: string | null } {
  // a trailing slash on the `root` setting would otherwise make every
  // startsWith below fail, silently classifying every event as ignore
  const root = rootArg.replace(/(?!^)\/+$/, "");
  const ignore = { bucket: "ignore", repo: null, wt: null } as const;
  // a new dir directly under ROOT may be a new repo; ROOT itself means rescan
  if (path === root) return { bucket: "unknown", repo: null, wt: null };
  if (!path.startsWith(root + "/")) return ignore; // we only watch ROOT
  const segs = path.slice(root.length + 1).split("/");
  const last = segs[segs.length - 1];
  // segs[0] is the repo's own directory name: a repo legitimately named
  // `build` or `target` must not ignore itself.
  // ponytail: a *nested* repo named after an ignore dir is still invisible.
  if (segs.slice(1).some((s) => IGNORE_DIRS.has(s))) return ignore;
  if (IGNORE_FILE.test(last)) return ignore;
  const g = segs.indexOf(".git");
  const inGit = g < 0 ? null : segs.slice(g + 1);
  if (inGit) {
    if (inGit[0] === "objects" || inGit[0] === "lfs") return ignore;
    if (last.endsWith(".lock")) return ignore;
  }
  const owner = ownerWorktree(path, [...owners.keys()]);
  // new repo appeared
  if (!owner) return { bucket: "unknown", repo: null, wt: null };
  const repo = owners.get(owner)!;
  // Everything under .git is repo-wide, so wt stays null: refs/heads is shared
  // by every worktree, so one branch update moves ahead/behind for any of them,
  // and a linked worktree's own HEAD and index live under .git/worktrees/<name>/,
  // which names the worktree but not its path. Only a working-tree file belongs
  // to exactly one worktree.
  if (inGit) {
    // linked worktrees keep refs/index under .git/worktrees/<name>/, so match
    // on position within .git rather than on an exact path
    if (
      inGit.includes("refs") || /^(HEAD|packed-refs|MERGE_HEAD)$/.test(last)
    ) {
      return { bucket: "refs", repo, wt: null };
    }
    if (last === "index") return { bucket: "index", repo, wt: null };
    return { bucket: "worktree", repo, wt: null };
  }
  return { bucket: "worktree", repo, wt: owner };
}

// ---- divergence: did the watcher miss a change? ----

export type DiffWorktree = {
  path: string;
  branch: string;
  head: string;
  ahead: number | null;
  behind: number | null;
  dirty: number;
  lastActivity: number;
  remote: string | null;
};
export type DiffRepo = { path: string; worktrees: DiffWorktree[] };
export type Divergence = {
  repo: string;
  worktree: string | null;
  field: string;
  watch: unknown;
  sweep: unknown;
};

// ports and pr are deliberately absent: they come from the global lsof timer
// and the gh timer, never from fs events, so a difference there says nothing
// about the watcher. isPrimary/webUrl follow the worktree list, not events.
const WT_FIELDS = [
  "branch",
  "head",
  "ahead",
  "behind",
  "dirty",
  "lastActivity",
  "remote",
] as const;

/**
 * Field-by-field diff of what events believe (`watch`) against a fresh full
 * sweep (`sweep`). Every entry is one change the watcher failed to deliver.
 * Naming the repo and the field is the whole point — a JSON string diff would
 * say "different" and nothing else.
 *
 * `exclude` drops repos that were touched while the sweep was running. A sweep
 * spans seconds: a repo read early, written mid-sweep and recomputed by the
 * watcher before the sweep ended disagrees for timing reasons alone. Excluding
 * that one repo keeps the other 120 measured.
 */
export function diffSnapshots(
  watch: Map<string, DiffRepo>,
  sweep: Map<string, DiffRepo>,
  exclude?: Set<string>,
): Divergence[] {
  const out: Divergence[] = [];
  const add = (
    repo: string,
    worktree: string | null,
    field: string,
    w: unknown,
    s: unknown,
  ) => {
    if (!exclude?.has(repo)) {
      out.push({ repo, worktree, field, watch: w, sweep: s });
    }
  };
  for (const [path, truth] of sweep) {
    const live = watch.get(path);
    if (!live) {
      add(path, null, "repoAdded", null, path);
      continue;
    }
    const stale = new Map(live.worktrees.map((w) => [w.path, w]));
    for (const tw of truth.worktrees) {
      const lw = stale.get(tw.path);
      if (!lw) {
        add(path, tw.path, "worktreeAdded", null, tw.path);
        continue;
      }
      stale.delete(tw.path);
      for (const f of WT_FIELDS) {
        // Object.is, not !==: ahead/behind come from .map(Number) and
        // lastActivity from Number(...), so both sides can be NaN. `!==` would
        // report NaN vs NaN forever — logged as null vs null, and never
        // healing, because the NaN is written into the map.
        if (!Object.is(lw[f], tw[f])) add(path, tw.path, f, lw[f], tw[f]);
      }
    }
    for (const p of stale.keys()) add(path, p, "worktreeRemoved", p, null);
  }
  for (const p of watch.keys()) {
    if (!sweep.has(p)) add(p, null, "repoRemoved", p, null);
  }
  return out;
}

// ---- backoff + storm: the safety valve ----

/**
 * Rolling count over the trailing `windowMs`, in `buckets` time slots.
 * Bounded memory and no pruning walk — a slot older than the window is simply
 * not counted, so the count decays with time even if nothing is ever added.
 * `now` is a parameter, so the caller (and the tests) own the clock.
 *
 * ponytail: slot-granular, so the count is accurate to windowMs/buckets. Both
 * users (a 60 s recompute window, a 5 s event window) are thresholds, not
 * billing.
 */
export function rateWindow(windowMs: number, buckets = 12) {
  const width = windowMs / buckets;
  const counts = new Array<number>(buckets).fill(0);
  const slots = new Array<number>(buckets).fill(-Infinity);
  const slotOf = (now: number) => Math.floor(now / width);
  const count = (now: number) => {
    const cur = slotOf(now);
    const oldest = cur - buckets + 1;
    let n = 0;
    // `<= cur` as well as `>= oldest`: a clock stepped backwards leaves slots
    // in the future, which are not in the trailing window either.
    for (let i = 0; i < buckets; i++) {
      if (slots[i] >= oldest && slots[i] <= cur) n += counts[i];
    }
    return n;
  };
  return {
    count,
    add(now: number) {
      const s = slotOf(now);
      const i = ((s % buckets) + buckets) % buckets;
      if (slots[i] !== s) {
        slots[i] = s;
        counts[i] = 0;
      }
      counts[i]++;
      return count(now);
    },
  };
}

/** Backoff state for one hot repo. Absent = not in backoff. */
export type HotState = { intervalMs: number; nextAt: number };

/**
 * One quiet interval: the repo was owed a recompute at `nextAt` and a whole
 * further interval passed. Only meaningful for a repo with nothing pending —
 * a *deferred* repo is late because we are holding it, not because it is
 * quiet, so the caller ANDs this with "not dirty".
 */
export const backoffOver = (st: HotState, now: number) =>
  now >= st.nextAt + st.intervalMs;

/**
 * May this dirty repo be recomputed now, and what is its backoff afterwards?
 * Pure: the caller keeps the state and the window.
 *
 * `hits` is that repo's recomputes in the trailing 60 s. Past `threshold` the
 * repo enters backoff and its interval doubles from 1 s to `maxMs`. `run:
 * false` means *later*, never *never*: the caller leaves the repo dirty.
 */
export function hotBackoff(
  st: HotState | undefined,
  hits: number,
  now: number,
  threshold: number,
  maxMs: number,
): { run: boolean; state: HotState | undefined } {
  if (st && now < st.nextAt) return { run: false, state: st }; // defer, keep dirty
  if (!st && hits < threshold) return { run: true, state: undefined };
  const intervalMs = Math.min(st ? st.intervalMs * 2 : 1000, maxMs);
  return { run: true, state: { intervalMs, nextAt: now + intervalMs } };
}

// ---- agent interface ----

export type FileRow = {
  path: string;
  status: string;
  added: number;
  removed: number;
  staged: boolean;
  unstaged: boolean;
};
export type Files = { base: string; files: FileRow[] };

const CONFLICT_XY = new Set(["UU", "AA", "DD", "AU", "UA", "DU", "UD"]);

export function statusCounts(
  entries: { xy: string }[],
): { staged: number; modified: number; untracked: number } {
  const untracked = entries.filter((e) => e.xy === "??").length;
  const rest = entries.filter((e) => e.xy !== "??");
  return {
    staged:
      rest.filter((e) => !CONFLICT_XY.has(e.xy) && e.xy[0] !== ".").length,
    modified: rest.filter((e) => e.xy[1] !== ".").length,
    untracked,
  };
}

export function parseUpstreamTrack(out: string): Set<string> {
  const gone = new Set<string>();
  for (const line of out.split("\n")) {
    const m = line.match(/^(\S+)\s*(.*)$/);
    if (m && m[2].trim() === "[gone]") gone.add(m[1]);
  }
  return gone;
}

const FAIL_CONCLUSION = new Set([
  "FAILURE",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
]);
const FAIL_STATE = new Set(["FAILURE", "ERROR"]);
const PENDING_STATUS = new Set(["QUEUED", "IN_PROGRESS"]);
const PENDING_STATE = new Set(["PENDING", "EXPECTED"]);

export function ciSummary(
  rollup: {
    name?: string;
    context?: string;
    status?: string;
    conclusion?: string;
    state?: string;
  }[],
): { state: "pass" | "fail" | "pending" | null; failing: string[] } {
  if (!rollup.length) return { state: null, failing: [] };
  const failing = rollup.filter((e) =>
    (e.conclusion && FAIL_CONCLUSION.has(e.conclusion)) ||
    (e.state && FAIL_STATE.has(e.state))
  );
  if (failing.length) {
    return {
      state: "fail",
      failing: failing.map((e) => e.name ?? e.context ?? ""),
    };
  }
  const pending = rollup.some((e) =>
    (e.status && PENDING_STATUS.has(e.status)) ||
    (e.state && PENDING_STATE.has(e.state))
  );
  return { state: pending ? "pending" : "pass", failing: [] };
}

// GitHub's GraphQL API reports an unfinished CheckRun's completedAt as this Go
// zero-time sentinel rather than null — reject anything that old as bogus.
const MIN_SANE_TIME = Date.parse("2000-01-01T00:00:00Z");
const validTime = (t?: string): number | undefined => {
  if (!t) return undefined;
  const ms = new Date(t).getTime();
  return ms > MIN_SANE_TIME ? ms : undefined;
};

/** When the current ci state actually started, per GitHub's own timestamps. */
export function ciSince(
  rollup: {
    name?: string;
    context?: string;
    conclusion?: string;
    state?: string;
    status?: string;
    startedAt?: string;
    completedAt?: string;
    createdAt?: string;
  }[],
  ciState: "pass" | "fail" | "pending" | null,
): number | null {
  if (!ciState) return null;
  const relevant = ciState === "fail"
    ? rollup.filter((e) =>
      (e.conclusion && FAIL_CONCLUSION.has(e.conclusion)) ||
      (e.state && FAIL_STATE.has(e.state))
    )
    : ciState === "pending"
    ? rollup.filter((e) =>
      (e.status && PENDING_STATUS.has(e.status)) ||
      (e.state && PENDING_STATE.has(e.state))
    )
    : rollup;
  const times = relevant
    .map((e) =>
      validTime(e.completedAt) ?? validTime(e.startedAt) ??
        validTime(e.createdAt)
    )
    .filter((t) => t !== undefined);
  return times.length ? Math.max(...times) : null;
}

/** When the current review decision was actually reached, per GitHub's reviews. */
export function reviewSince(
  reviews: { state?: string; submittedAt?: string }[],
  decision: string,
): number | null {
  if (!decision) return null;
  const times = reviews
    .filter((r) => r.state === decision)
    .map((r) => r.submittedAt)
    .filter((t) => !!t)
    .map((t) => new Date(t!).getTime());
  return times.length ? Math.max(...times) : null;
}

export type CardCheck = {
  name: string;
  bucket: "pass" | "fail" | "pending" | "skipping" | "cancel";
  required: boolean;
  url: string;
  startedAt: number | null;
  completedAt: number | null;
};
export type CardReview = {
  login: string;
  state: string;
  at: number | null;
  url: string;
};
export type CardThread = {
  path: string;
  line: number | null;
  login: string;
  body: string;
  tag: string;
  url: string;
  at: number | null;
  replies: number;
  lastBy: string;
  resolved: boolean;
};
export type CardComment = {
  login: string;
  body: string;
  url: string;
  at: number | null;
  review: boolean;
};
export type PrCard = {
  author: string;
  createdAt: number | null;
  updatedAt: number | null;
  headRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeState: string;
  queue: { position: number; state: string } | null;
  /** vs the base branch, straight from GitHub. null when it didn't answer. */
  ahead: number | null;
  behind: number | null;
  reviews: CardReview[];
  awaiting: string[];
  threads: CardThread[];
  comments: CardComment[];
  checks: CardCheck[];
};

/** Markdown/HTML comment body as plain text, one line per paragraph. */
export const snippet = (body = "") =>
  body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/:[a-z_]+:/g, " ")
    .replace(/[*_`#>|]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim()
    .slice(0, 4000);

const VERDICT = new Set(["APPROVED", "CHANGES_REQUESTED"]);
const PASS_CONCLUSION = new Set(["SUCCESS", "NEUTRAL"]);

function checkBucket(c: {
  status?: string;
  conclusion?: string;
  state?: string;
}): CardCheck["bucket"] {
  if (c.state) {
    return c.state === "SUCCESS"
      ? "pass"
      : PENDING_STATE.has(c.state)
      ? "pending"
      : "fail";
  }
  if (c.status !== "COMPLETED") return "pending";
  if (PASS_CONCLUSION.has(c.conclusion ?? "")) return "pass";
  if (c.conclusion === "SKIPPED" || c.conclusion === "STALE") return "skipping";
  if (c.conclusion === "CANCELLED") return "cancel";
  return "fail";
}

type Login = { login?: string; name?: string } | null | undefined;
const who = (a: Login) => a?.login ?? a?.name ?? "ghost";

// deno-lint-ignore no-explicit-any
type Gql = any;

/** The `pullRequest` object from forest's card GraphQL query, shaped for the hover card. */
export function prCard(d: Gql): PrCard {
  const author = who(d.author);
  const latest = new Map<string, CardReview>();
  const reviews: Gql[] = [...(d.reviews?.nodes ?? [])].sort((a, b) =>
    (a.submittedAt ?? "").localeCompare(b.submittedAt ?? "")
  );
  for (const r of reviews) {
    const login = who(r.author);
    if (login === author) continue;
    if (!VERDICT.has(r.state) && r.state !== "COMMENTED") continue;
    const prev = latest.get(login);
    if (prev && VERDICT.has(prev.state) && !VERDICT.has(r.state)) continue;
    latest.set(login, {
      login,
      state: r.state,
      at: validTime(r.submittedAt) ?? null,
      url: r.url ?? "",
    });
  }
  const comments: CardComment[] = [
    ...(d.comments?.nodes ?? []).map((c: Gql) => ({
      login: who(c.author),
      body: snippet(c.body),
      url: c.url ?? "",
      at: validTime(c.createdAt) ?? null,
      review: false,
    })),
    ...reviews.map((r) => ({
      login: who(r.author),
      body: snippet(r.body),
      url: r.url ?? "",
      at: validTime(r.submittedAt) ?? null,
      review: true,
    })),
  ].filter((c) => c.body).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const contexts = d.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts
    ?.nodes ?? [];
  return {
    author,
    createdAt: validTime(d.createdAt) ?? null,
    updatedAt: validTime(d.updatedAt) ?? null,
    headRefName: d.headRefName ?? "",
    additions: d.additions ?? 0,
    deletions: d.deletions ?? 0,
    changedFiles: d.changedFiles ?? 0,
    mergeState: d.mergeStateStatus ?? "UNKNOWN",
    queue: d.mergeQueueEntry
      ? { position: d.mergeQueueEntry.position, state: d.mergeQueueEntry.state }
      : null,
    ahead: d.baseRef?.compare?.aheadBy ?? null,
    behind: d.baseRef?.compare?.behindBy ?? null,
    reviews: [...latest.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
    awaiting: [
      ...new Set<string>(
        (d.reviewRequests?.nodes ?? [])
          .map((r: { requestedReviewer: Login }) => who(r.requestedReviewer))
          .filter((l: string) => !latest.has(l)),
      ),
    ],
    threads: (d.reviewThreads?.nodes ?? []).map((t: Gql) => {
      const first = t.comments?.nodes?.[0] ?? {};
      return {
        path: t.path ?? "",
        line: t.line ?? t.originalLine ?? null,
        login: who(first.author),
        body: snippet(first.body),
        tag: first.body?.match(/\bP([0-3]) Badge/)?.[0].slice(0, 2) ?? "",
        url: first.url ?? "",
        at: validTime(first.createdAt) ?? null,
        replies: Math.max(0, (t.comments?.totalCount ?? 1) - 1),
        lastBy: who(t.last?.nodes?.[0]?.author),
        resolved: !!t.isResolved,
      };
    }),
    comments,
    checks: contexts.map((c: Gql) => ({
      name: c.name ?? c.context ?? "",
      bucket: checkBucket(c),
      required: !!c.isRequired,
      url: c.detailsUrl ?? c.targetUrl ?? "",
      startedAt: validTime(c.startedAt) ?? null,
      completedAt: validTime(c.completedAt) ??
        (c.state && !PENDING_STATE.has(c.state)
          ? validTime(c.createdAt) ?? null
          : null),
    })),
  };
}

export type PrStatus = {
  tone: "ok" | "warn" | "bad" | "ask" | "done" | "off";
  glyph: "" | "conflict" | "fail" | "changes" | "behind";
  label: string;
  weight: "loud" | "quiet";
  since: number | null;
  sinceLabel: string;
};

const READY = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"]);

/** The next thing between this PR and merge; pill, timer and card header all read it. */
export function prStatus(pr: {
  state: string;
  stateSince: number;
  isDraft: boolean;
  mergeState: string;
  queue?: { position: number } | null;
  mergeable: string;
  reviewDecision: string;
  ci: { state: string | null };
  ciSince: number | null;
  reviewSince: number | null;
}): PrStatus {
  const at = (since: number | null, sinceLabel: string) => ({
    since,
    sinceLabel,
  });
  const open = at(pr.stateSince, "open");
  if (pr.state === "MERGED") {
    return {
      tone: "done",
      glyph: "",
      label: "Merged",
      weight: "quiet",
      ...at(pr.stateSince, "merged"),
    };
  }
  if (pr.state === "CLOSED") {
    return {
      tone: "off",
      glyph: "",
      label: "Closed",
      weight: "quiet",
      ...at(pr.stateSince, "closed"),
    };
  }
  if (pr.isDraft || pr.mergeState === "DRAFT") {
    return {
      tone: "off",
      glyph: "",
      label: "Draft",
      weight: "quiet",
      ...open,
    };
  }
  if (pr.queue) {
    return {
      tone: "ok",
      glyph: "",
      label: "In merge queue",
      weight: "quiet",
      ...open,
    };
  }
  if (pr.mergeable === "CONFLICTING" || pr.mergeState === "DIRTY") {
    return {
      tone: "bad",
      glyph: "conflict",
      label: "Conflicts",
      weight: "loud",
      ...open,
    };
  }
  if (pr.reviewDecision === "CHANGES_REQUESTED") {
    return {
      tone: "bad",
      glyph: "changes",
      label: "Changes requested",
      weight: "loud",
      ...at(pr.reviewSince, "changes requested"),
    };
  }
  if (pr.ci.state === "fail") {
    return {
      tone: "bad",
      glyph: "fail",
      label: "Checks failing",
      weight: "loud",
      ...at(pr.ciSince, "failing"),
    };
  }
  if (READY.has(pr.mergeState)) {
    return {
      tone: "ok",
      glyph: "",
      label: "Ready to merge",
      weight: "loud",
      ...(pr.reviewDecision === "APPROVED"
        ? at(pr.reviewSince, "approved")
        : open),
    };
  }
  if (pr.mergeState === "BEHIND") {
    return {
      tone: "bad",
      glyph: "behind",
      label: "Behind base",
      weight: "quiet",
      ...open,
    };
  }
  if (pr.reviewDecision === "REVIEW_REQUIRED") {
    return {
      tone: "ask",
      glyph: "",
      label: "Needs review",
      weight: "loud",
      ...open,
    };
  }
  if (pr.ci.state === "pending") {
    return {
      tone: "warn",
      glyph: "",
      label: "Checks running",
      weight: "quiet",
      ...at(pr.ciSince, "running"),
    };
  }
  if (pr.mergeState === "BLOCKED") {
    return {
      tone: "bad",
      glyph: "",
      label: "Blocked by branch rules",
      weight: "quiet",
      ...open,
    };
  }
  return {
    tone: "warn",
    glyph: "",
    label: "Checking",
    weight: "quiet",
    ...open,
  };
}

export type Bucket = "attention" | "inflight" | "done" | "none";

type Ranked = {
  pr: Worktree["pr"];
  dirty: number;
  behindMain: number | null;
};

export function bucket(w: Ranked): Bucket {
  const pr = w.pr;
  if (!pr) return "none";
  if (pr.state !== "OPEN") return "done";
  const s = prStatus(pr);
  const hot = s.glyph === "conflict" || s.glyph === "changes" ||
    s.glyph === "fail";
  return hot || (w.behindMain ?? 0) > 0 ? "attention" : "inflight";
}

const BUCKET_ORDER: Bucket[] = ["attention", "inflight", "done", "none"];

export function orderWts<T extends Ranked & { lastActivity: number }>(
  wts: T[],
): T[] {
  return [...wts].sort((a, b) =>
    BUCKET_ORDER.indexOf(bucket(a)) - BUCKET_ORDER.indexOf(bucket(b)) ||
    b.lastActivity - a.lastActivity
  );
}

const SUMMARY: [(s: PrStatus) => boolean, string][] = [
  [(s) => s.glyph === "fail", "failing"],
  [(s) => s.glyph === "conflict", "conflicts"],
  [(s) => s.glyph === "changes", "changes requested"],
  [(s) => s.tone === "ask", "in review"],
  [(s) => s.tone === "ok", "ready"],
];

export function bucketSummary(wts: Ranked[]): string {
  const sts = wts.flatMap((w) => w.pr ? [prStatus(w.pr)] : [])
    .filter((s) => s.weight === "loud");
  return SUMMARY.flatMap(([is, label]) => {
    const n = sts.filter(is).length;
    return n ? [`${n} ${label}`] : [];
  }).join(" · ");
}

/** Reviewers whose latest verdict is APPROVED; a comment does not change a verdict. */
export function approvals(
  reviews: {
    author?: { login?: string };
    state?: string;
    submittedAt?: string;
  }[],
): number {
  const latest = new Map<string, string>();
  const sorted = [...reviews].sort((a, b) =>
    (a.submittedAt ?? "").localeCompare(b.submittedAt ?? "")
  );
  for (const r of sorted) {
    if (r.state === "COMMENTED") continue;
    latest.set(r.author?.login ?? "", r.state ?? "");
  }
  return [...latest.values()].filter((s) => s === "APPROVED").length;
}

/** Path-shaped input only: anything else is a fuzzy selector, left alone. */
export const normPath = (p: string, home = "") =>
  p.replace(/^~\/?/, home + "/").replace(/\/+/g, "/").replace(/(.)\/$/, "$1");

/** Pasted path text (quoted, a stack frame, a file:// URL, trailing :line:col) into a bare path + line. */
export function parseOpenInput(s: string): { path: string; line: number } {
  let t = s.trim();
  const quoted = t.match(/^(['"`])([\s\S]*)\1$/);
  if (quoted) t = quoted[2].trim();
  const frame = t.match(/^at\s+.+?\s+\(([^)]+)\)$/) ?? t.match(/^\(([^)]+)\)$/);
  if (frame) t = frame[1].trim();
  if (t.startsWith("file://")) {
    const rest = t.slice("file://".length);
    try {
      t = decodeURIComponent(rest);
    } catch {
      t = rest;
    }
  }
  let line = 0;
  const loc = t.match(/^(.*?):(\d+)(?::\d+)?$/);
  if (loc) {
    t = loc[1];
    line = Number(loc[2]);
  }
  return { path: t, line };
}

const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "forest-app.localhost",
]);

/** Loopback remote address AND a Host header naming this server, not a proxied/foreign one. */
const WRITE_HOSTNAMES = new Set([
  ...LOCAL_HOSTNAMES,
  "forest-server.localhost",
]);

/** A write must name a local Host (no DNS rebinding) and come from no Origin
 * or a local one on the server, vite or this listener's port (no CSRF). */
export function isTrustedWrite(
  hostHeader: string | null,
  origin: string | null,
): boolean {
  let host: URL, from: URL;
  try {
    host = new URL("http://" + hostHeader);
    if (!hostHeader || !WRITE_HOSTNAMES.has(host.hostname)) return false;
    if (origin === null) return true;
    from = new URL(origin);
  } catch {
    return false;
  }
  return from.protocol === "http:" && WRITE_HOSTNAMES.has(from.hostname) &&
    ["38471", "38472", host.port].includes(from.port);
}

export function isLocalRequest(
  remoteHost: string,
  hostHeader: string | null,
): boolean {
  const loopback = remoteHost === "::1" ||
    /^127\./.test(remoteHost) ||
    /^::ffff:127\./.test(remoteHost);
  if (!loopback || !hostHeader) return false;
  let hostname: string;
  try {
    hostname = new URL("http://" + hostHeader).hostname;
  } catch {
    return false;
  }
  return LOCAL_HOSTNAMES.has(hostname);
}

export function selectWt<
  T extends { path: string; branch: string; repo: string },
>(sel: string, rows: T[], home = ""): { wt: T } | { candidates: T[] } {
  const owner = ownerWorktree(normPath(sel, home), rows.map((r) => r.path));
  if (owner) return { wt: rows.find((r) => r.path === owner)! };
  const candidates = rows.filter((r) =>
    r.branch.includes(sel) || r.repo.includes(sel)
  );
  return candidates.length === 1 ? { wt: candidates[0] } : { candidates };
}

export const qbool = z.union([
  z.boolean(),
  z.literal("true"),
  z.literal("1"),
  z.literal("false"),
  z.literal("0"),
]).transform((v) => v === true || v === "true" || v === "1");

export const qnum = z.union([
  z.number(),
  z.string().regex(/^\d+$/).transform(Number),
]).pipe(z.number().int().min(0));

// ---- file explorer ----

/** Max entries a directory walk collects before giving up. */
export const TREE_CAP = 5000;

export type TreeRow = {
  path: string;
  name: string;
  depth: number;
  dir: boolean;
};
type TreeNode = Map<string, TreeNode>;

/** Visible rows of a path tree: folders first, children only under `open` folders; `dirs` are folders even before their contents load. */
export function treeRows(
  paths: string[],
  open: Record<string, boolean>,
  dirs: string[] = [],
): TreeRow[] {
  const root: TreeNode = new Map();
  const dirSet = new Set(dirs);
  for (const p of [...dirs, ...paths]) {
    let n = root;
    for (const s of p.split("/")) {
      if (!n.has(s)) n.set(s, new Map());
      n = n.get(s)!;
    }
  }
  const rows: TreeRow[] = [];
  const walk = (n: TreeNode, pre: string, depth: number) => {
    const isDir = (name: string, k: TreeNode) =>
      k.size > 0 || dirSet.has(pre + name);
    const kids = [...n].sort(([a, x], [b, y]) =>
      Number(isDir(b, y)) - Number(isDir(a, x)) || a.localeCompare(b)
    );
    for (const [name, k] of kids) {
      const path = pre + name;
      const dir = k.size > 0 || dirSet.has(path);
      rows.push({ path, name, depth, dir });
      if (k.size && open[path]) walk(k, path + "/", depth + 1);
    }
  };
  walk(root, "", 0);
  return rows;
}

/** `git ls-files --ignored --directory` entries as ignored files and folders; a folder git lists only because everything under it is ignored is dropped, since its own entries cover it. */
export function parseIgnored(
  entries: string[],
): { files: string[]; dirs: string[] } {
  const own = entries.filter((e) =>
    !(e.endsWith("/") && entries.some((o) => o !== e && o.startsWith(e)))
  );
  return {
    files: own.filter((e) => !e.endsWith("/")),
    dirs: own.filter((e) => e.endsWith("/")).map((e) => e.slice(0, -1)),
  };
}

/** Whether a tree path is git-ignored, given ignored files and folders. */
export const isIgnoredPath = (path: string, ignored: string[]) =>
  ignored.some((i) => path === i || path.startsWith(i + "/"));

type RowState = {
  path: string;
  head: string;
  dirty: number;
  staged: number;
  modified: number;
  ahead: number | null;
  aheadMain: number | null;
  lastActivity: number;
};

/** Paths of the rows that are new or whose git state moved since the previous snapshot. The first snapshot changes nothing. */
export function changedWts(prev: RowState[], next: RowState[]): Set<string> {
  if (!prev.length) return new Set();
  const sig = (w: RowState) =>
    [
      w.head,
      w.dirty,
      w.staged,
      w.modified,
      w.ahead,
      w.aheadMain,
      w.lastActivity,
    ].join(":");
  const was = new Map(prev.map((w) => [w.path, sig(w)]));
  return new Set(
    next.filter((w) => was.get(w.path) !== sig(w)).map((w) => w.path),
  );
}

/** Every ancestor folder of the given paths, for marking folders that hold changes. */
export function ancestorDirs(paths: string[]): Set<string> {
  const dirs = new Set<string>();
  for (const p of paths) {
    for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) {
      dirs.add(p.slice(0, i));
    }
  }
  return dirs;
}

export const MAX_PREVIEW = 1 << 20;

const SIZE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"];

export const fmtSize = (n: number) => {
  const i = Math.min(Math.floor(Math.log10(n || 1) / 3), 3);
  return new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: SIZE_UNITS[i],
    unitDisplay: i ? "short" : "long",
    maximumFractionDigits: 1,
  }).format(n / 1000 ** i);
};

export const fmtCount = new Intl.NumberFormat().format;

export type Encoding = "utf-8" | "utf-16le" | "utf-16be";

/** A file's text encoding from its first bytes: a UTF-16 BOM, else NUL means binary. */
export function sniff(head: Uint8Array): Encoding | "binary" {
  if (head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  if (head[0] === 0xfe && head[1] === 0xff) return "utf-16be";
  return head.subarray(0, 8000).includes(0) ? "binary" : "utf-8";
}

/** `git grep -z -n` output as hits, at most `limit`, each line trimmed and cut to 200 chars. */
export function parseGrep(out: string, limit = 200) {
  return out.split("\n").filter(Boolean).slice(0, limit).map((l) => {
    const [path, line, ...text] = l.split("\0");
    return {
      path,
      line: Number(line),
      text: text.join("\0").trim().slice(0, 200),
    };
  });
}

/** `/api/raw` URL for a file; the name segment titles PDF viewers and "Save as". */
export const rawUrl = (wt: string, path: string) =>
  `/api/raw/${encodeURIComponent(path.split("/").pop() ?? "")}?wt=${
    encodeURIComponent(wt)
  }&path=${encodeURIComponent(path)}`;

export type ByteClass = "nul" | "txt" | "ws" | "ctl" | "hi";

/** hexyl's byte classes: NUL, printable ASCII, whitespace, other ASCII, non-ASCII. */
export function byteClass(b: number): ByteClass {
  if (b === 0) return "nul";
  if (b > 0x20 && b < 0x7f) return "txt";
  if (b === 0x20 || (b >= 0x09 && b <= 0x0d)) return "ws";
  return b < 0x80 ? "ctl" : "hi";
}

const BYTE_GLYPH = { nul: "⋄", ws: "_", ctl: "•", hi: "×" };

/** Decodes one chunk of a streamed file. A trailing CR waits for the next chunk so a split CRLF stays one line break. */
export function decodeChunk(
  s: { dec: TextDecoder; carry: string },
  buf: Uint8Array,
  last: boolean,
): string {
  const text = s.carry + s.dec.decode(buf, { stream: !last });
  s.carry = !last && text.endsWith("\r") ? "\r" : "";
  return s.carry ? text.slice(0, -1) : text;
}

/** One ASCII-gutter glyph per byte, hexyl style. */
export function byteChar(b: number): string {
  const c = byteClass(b);
  return c === "txt" ? String.fromCharCode(b) : BYTE_GLYPH[c];
}

export type Kind =
  | "ci-failed"
  | "ci-failed-optional"
  | "changes-requested"
  | "new-comment"
  | "conflict"
  | "autorebase-failed"
  | "half-done"
  | "pushed-to-branch"
  | "gh-error"
  | "ready-to-merge"
  | "ci-passed"
  | "approved"
  | "ready-for-review"
  | "behind-base"
  | "ci-stuck"
  | "pr-opened"
  | "pr-merged"
  | "pr-closed"
  | "queued"
  | "dequeued"
  | "automerge-changed"
  | "wt-added"
  | "wt-removed"
  | "branch-switched"
  | "merged-deletable"
  | "branch-gone"
  | "orphan-server"
  | "server-died"
  | "stale-dirty"
  | "unpushed";

export type Deliver = "off" | "app" | "os" | "both";

const FETCH_HINT =
  "Only after a fetch; Forest fetches for auto-rebase worktrees";

export const KINDS: Record<
  Kind,
  { group: "act" | "move" | "life" | "clean"; label: string; hint?: string }
> = {
  "ci-failed": {
    group: "act",
    label: "Required check failed",
    hint: "Checks with no card yet count as required",
  },
  "ci-failed-optional": {
    group: "act",
    label: "Optional check failed",
    hint: "Repos without branch protection report every check as optional",
  },
  "changes-requested": { group: "act", label: "Changes requested" },
  "new-comment": { group: "act", label: "New comment" },
  "conflict": { group: "act", label: "Merge conflict" },
  "autorebase-failed": { group: "act", label: "Auto-rebase failed" },
  "half-done": {
    group: "act",
    label: "Rebase or merge left half done",
    hint: "Idle mid-rebase, merge or cherry-pick",
  },
  "pushed-to-branch": {
    group: "act",
    label: "Someone pushed to your branch",
    hint: FETCH_HINT,
  },
  "gh-error": { group: "act", label: "GitHub CLI error" },
  "ready-to-merge": {
    group: "move",
    label: "Ready to merge",
    hint: "Not sent when auto-merge is on",
  },
  "ci-passed": { group: "move", label: "CI passed" },
  "approved": { group: "move", label: "Approved" },
  "ready-for-review": { group: "move", label: "Ready for review" },
  "behind-base": { group: "move", label: "Behind base" },
  "ci-stuck": { group: "move", label: "CI stuck" },
  "pr-opened": { group: "life", label: "PR opened" },
  "pr-merged": { group: "life", label: "PR merged" },
  "pr-closed": { group: "life", label: "PR closed" },
  "queued": { group: "life", label: "Added to merge queue" },
  "dequeued": {
    group: "life",
    label: "Removed from merge queue",
    hint: "Still open: failed in the queue or taken out",
  },
  "automerge-changed": { group: "life", label: "Auto-merge changed" },
  "wt-added": { group: "life", label: "Worktree added" },
  "wt-removed": { group: "life", label: "Worktree removed" },
  "branch-switched": { group: "life", label: "Branch switched" },
  "merged-deletable": { group: "clean", label: "Merged and safe to delete" },
  "branch-gone": {
    group: "clean",
    label: "Upstream branch gone",
    hint: FETCH_HINT,
  },
  "orphan-server": { group: "clean", label: "Server running on merged PR" },
  "server-died": { group: "clean", label: "Server stopped" },
  "stale-dirty": { group: "clean", label: "Stale uncommitted changes" },
  "unpushed": { group: "clean", label: "Unpushed commits" },
};

export type Draft = {
  kind: Kind;
  key: string;
  scope: string;
  repo: string;
  wt: string | null;
  pr: number | null;
  title: string;
  body: string;
  url: string | null;
};

export type Facts = { active: Map<string, Draft>; known: Set<string> };

const FALLING = new Set<Kind>(["wt-removed", "server-died", "dequeued"]);
const MID_OP = new Set(["rebase", "merge", "cherry-pick"]);

export const snoozeKey = (d: Pick<Draft, "kind" | "wt" | "repo">) =>
  `${d.kind}:${d.wt ?? d.repo}`;

export function facts(
  repos: Repo[],
  ctx: {
    now: number;
    ciStuckMin: number;
    halfDoneMin: number;
    staleDirtyDays: number;
    unpushedHours: number;
  },
): Facts {
  const active = new Map<string, Draft>();
  const known = new Set<string>();
  const idle = (w: Worktree, ms: number) => ctx.now - w.lastActivity > ms;
  for (const r of repos) {
    const rs = `repo:${r.path}`;
    known.add(rs);
    if (r.prError) {
      active.set(`gh-error:${r.path}`, {
        kind: "gh-error",
        key: `gh-error:${r.path}`,
        scope: rs,
        repo: r.path,
        wt: null,
        pr: null,
        title: `${KINDS["gh-error"].label}: ${r.name}`,
        body: r.prError,
        url: null,
      });
    }
    for (const w of r.worktrees) {
      const pr = w.pr;
      const name = pr
        ? `${r.name} #${pr.number}`
        : `${r.name} · ${w.path.slice(w.path.lastIndexOf("/") + 1)}`;
      const add = (
        kind: Kind,
        scope: string,
        on: unknown,
        disc: string | number | null = null,
        body = pr?.title ?? w.branch,
        url = pr?.url ?? null,
      ) => {
        if (!on) return;
        const key = `${kind}:${w.path}${disc === null ? "" : `:${disc}`}`;
        active.set(key, {
          kind,
          key,
          scope,
          repo: r.path,
          wt: w.path,
          pr: pr?.number ?? null,
          title: `${KINDS[kind].label}: ${name}`,
          body,
          url,
        });
      };
      const ws = `wt:${w.path}:${w.branch}`;
      known.add(ws);
      add("wt-added", rs, true, null, w.branch);
      add("wt-removed", rs, true, null, w.branch);
      if (w.branch !== "(detached)" && !w.state) {
        known.add(`branch:${w.path}`);
        add("branch-switched", `branch:${w.path}`, true, w.branch, w.branch);
      }
      add(
        "autorebase-failed",
        ws,
        w.autoRebase?.error,
        null,
        w.autoRebase?.error ?? "",
      );
      add(
        "half-done",
        ws,
        w.state && MID_OP.has(w.state) && idle(w, ctx.halfDoneMin * 60_000),
        null,
        `${w.state} in progress`,
      );
      add(
        "pushed-to-branch",
        ws,
        (w.behind ?? 0) > 0 && (w.ahead ?? 0) === 0,
        null,
        `${w.behind} new`,
      );
      add("branch-gone", ws, w.gone, null, w.branch);
      for (const p of w.ports) add("server-died", ws, true, p, `port ${p}`);
      add(
        "stale-dirty",
        ws,
        w.dirty > 0 && idle(w, ctx.staleDirtyDays * 86_400_000),
        null,
        `${w.dirty} changed files`,
      );
      add(
        "unpushed",
        ws,
        (w.ahead ?? 0) > 0 && idle(w, ctx.unpushedHours * 3_600_000),
        null,
        `${w.ahead} unpushed commits`,
      );
      if (!r.prListed) continue;
      const ls = `prs:${w.path}:${w.branch}`;
      known.add(ls);
      if (!pr) {
        add("behind-base", ws, (w.behindMain ?? 0) > 0, w.behindMain);
        continue;
      }
      const merged = pr.state === "MERGED";
      add("pr-opened", ls, pr.state === "OPEN", pr.number);
      add("pr-merged", ls, merged, pr.number);
      add("pr-closed", ls, pr.state === "CLOSED", pr.number);
      add("merged-deletable", ls, merged && !w.dirty && !(w.ahead ?? 0));
      add(
        "orphan-server",
        ls,
        merged && w.ports.length,
        null,
        `port ${w.ports.join(", ")}`,
      );
      if (pr.detailAt == null) continue;
      const ps = `pr:${w.path}#${pr.number}`;
      known.add(ps);
      const open = pr.state === "OPEN";
      const approved = pr.reviewDecision === "APPROVED";
      if (pr.ci.state === "fail") {
        const optional = new Set(
          pr.card?.checks.filter((c) => !c.required).map((c) => c.name),
        );
        for (const n of pr.ci.failing.length ? pr.ci.failing : [null]) {
          const k = n !== null && optional.has(n)
            ? "ci-failed-optional"
            : "ci-failed";
          add(k, ps, true, n, n ?? pr.title);
        }
      }
      const qs = `${ps}:queue`;
      if (open) known.add(qs);
      add("queued", qs, pr.queue, pr.number);
      add("dequeued", qs, pr.queue, pr.number);
      add("changes-requested", ps, pr.reviewDecision === "CHANGES_REQUESTED");
      add("conflict", ps, pr.mergeable === "CONFLICTING");
      add(
        "ready-to-merge",
        ps,
        open && !pr.isDraft && approved && pr.ci.state === "pass" &&
          pr.mergeState === "CLEAN" && !pr.autoMerge && !pr.queue,
      );
      add("ci-passed", ps, pr.ci.state === "pass");
      add("approved", ps, approved);
      add("ready-for-review", ps, open && !pr.isDraft);
      add("behind-base", ps, open && pr.mergeState === "BEHIND");
      add(
        "ci-stuck",
        ps,
        pr.ci.state === "pending" && pr.ciSince != null &&
          ctx.now - pr.ciSince > ctx.ciStuckMin * 60_000,
      );
      add(
        "automerge-changed",
        ps,
        true,
        pr.autoMerge ? "on" : "off",
        `auto-merge ${pr.autoMerge ? "on" : "off"}`,
      );
      const card = pr.card;
      if (!card) continue;
      const cs = `card:${w.path}#${pr.number}`;
      known.add(cs);
      for (const c of card.threads) {
        add(
          "new-comment",
          cs,
          c.url && c.lastBy !== card.author,
          `${c.url}#${c.replies}`,
          `${c.login}: ${c.body}`,
          c.url,
        );
      }
      for (const c of card.comments) {
        add(
          "new-comment",
          cs,
          c.url && c.login !== card.author,
          c.url,
          `${c.login}: ${c.body}`,
          c.url,
        );
      }
    }
  }
  return { active, known };
}

export function edges(prev: Facts, next: Facts): Draft[] {
  const out: Draft[] = [];
  for (const [k, d] of next.active) {
    if (
      !FALLING.has(d.kind) && !prev.active.has(k) && prev.known.has(d.scope)
    ) {
      out.push(d);
    }
  }
  for (const [k, d] of prev.active) {
    if (FALLING.has(d.kind) && !next.active.has(k) && next.known.has(d.scope)) {
      out.push(d);
    }
  }
  const ready = new Set(
    out.filter((d) => d.kind === "ready-to-merge").map((d) => d.wt),
  );
  return out.filter((d) =>
    !((d.kind === "ci-passed" || d.kind === "approved") && ready.has(d.wt))
  );
}

export function agoText(now: number, ms: number | null | undefined): string {
  if (!ms) return "—";
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function dur(ms: number | null | undefined): string {
  if (ms == null || ms < 0) return "–";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export const clip = (t = "", n = 48) =>
  t.length > n ? t.slice(0, n - 1) + "…" : t;

// uuid v7 ids (Codex) start with a timestamp, so their tail tells them apart.
export const shortId = (id: string) =>
  id[14] === "7" ? id.slice(-8) : id.slice(0, 8);

export function splitPath(p: string): [string, string] {
  const i = p.lastIndexOf("/");
  return i < 0 ? ["", p] : [p.slice(0, i + 1), p.slice(i + 1)];
}

export const relWt = (r: { path: string }, w: { path: string }) =>
  w.path === r.path
    ? "."
    : w.path.startsWith(r.path + "/")
    ? w.path.slice(r.path.length + 1)
    : w.path;

type AbRow =
  & Pick<
    Worktree,
    "ahead" | "behind" | "aheadMain" | "behindMain"
  >
  & {
    pr?: {
      state: string;
      card?: { ahead?: number | null; behind?: number | null } | null;
    } | null;
  };

// while a PR is open, "behind" should mean behind its base branch, not behind
// this worktree's own pushed remote (which is usually 0 once it's pushed).
// GitHub's own count wins: the local base ref is only as fresh as the last
// fetch, so a stale one reads "up to date" while the PR is already behind.
export function prAb(w: AbRow) {
  if (w.pr?.state !== "OPEN") return { ahead: w.ahead, behind: w.behind };
  const c = w.pr.card;
  return {
    ahead: c?.ahead ?? w.aheadMain,
    behind: c?.behind ?? w.behindMain,
  };
}

export const renamed = (w: Pick<Worktree, "remote" | "branch">) =>
  w.remote && w.remote !== w.branch ? w.remote : null;

export const branchUrl = (
  r: { webUrl: string | null } | undefined,
  w: Pick<Worktree, "remote">,
) =>
  r?.webUrl && w.remote
    ? `${r.webUrl}/tree/${
      w.remote.split("/").map(encodeURIComponent).join("/")
    }`
    : null;

export function dirName(w: Pick<Worktree, "path" | "branch" | "isPrimary">) {
  const d = w.path.split("/").pop();
  return !w.isPrimary && d !== w.branch.split("/").pop() ? d : null;
}

// gh failures (missing, signed out, no access) would otherwise just look like a
// repo with no PRs.
export function prOffSummary(
  repos: Pick<Repo, "name" | "webUrl" | "prError">[],
) {
  const bad = repos.filter((r) => r.prError);
  if (!bad.length) return null;
  const all = bad.length === repos.filter((r) => r.webUrl).length;
  const where = all
    ? ""
    : bad.length > 3
    ? ` in ${bad.length} repos`
    : ` in ${bad.map((r) => r.name).join(", ")}`;
  const why = [...new Set(bad.map((r) => r.prError))].join("; ");
  return {
    text: `PR badges off${where}: ${why}`,
    detail: bad.map((r) => `${r.name}: ${r.prError}`).join("\n"),
  };
}

export function commonPrefix(xs: string[]): string {
  let common = xs[0] ?? "";
  for (const x of xs) {
    while (!x.startsWith(common)) common = common.slice(0, -1);
  }
  return common;
}

type Col = { key: string; width: string };

export const colTemplate = (
  cols: Col[],
  lead: Col | undefined,
  widths: Record<string, string>,
) =>
  [
    "calc(0.75rem + (2 - var(--depth, 0)) * var(--indent))",
    ...cols.map((c) =>
      widths[c.key] ?? (c === lead ? "minmax(0, 1fr)" : c.width)
    ),
    ...(lead && !widths[lead.key] ? [] : ["minmax(0, 1fr)"]),
  ].join(" ");

export const colsMin = (
  cols: Col[],
  lead: Col | undefined,
  widths: Record<string, string>,
) =>
  `calc(${
    [
      "3.75rem",
      `${(cols.length + 1) * 0.5}rem`,
      ...cols.map((c) => widths[c.key] ?? (c === lead ? "12rem" : c.width)),
    ].join(" + ")
  })`;
