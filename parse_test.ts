import { assert, assertEquals, assertThrows } from "@std/assert";
import type { DiffWorktree, PrCard } from "./parse.ts";
import {
  agoText,
  ancestorDirs,
  approvals,
  backoffOver,
  branchUrl,
  bucket,
  bucketSummary,
  byteChar,
  byteClass,
  changedWts,
  ciSince,
  ciSummary,
  clampMenu,
  classifyPath,
  clip,
  colsMin,
  colTemplate,
  commonPrefix,
  decodeChunk,
  diffSnapshots,
  dirName,
  discardPrompt,
  dur,
  fmtCount,
  fmtSize,
  hotBackoff,
  isIgnoredPath,
  isLocalRequest,
  isTrustedWrite,
  limiter,
  normPath,
  orderWts,
  ownerWorktree,
  parseDiffHunks,
  parseGrep,
  parseIgnored,
  parseLsofPidPorts,
  parseOpenInput,
  parsePs,
  parseStatus,
  parseUpstreamTrack,
  parseWorktreeList,
  pool,
  prAb,
  prCard,
  procsByCwd,
  prOffSummary,
  prStatus,
  qbool,
  qnum,
  rateWindow,
  rawUrl,
  relWt,
  remoteWebUrl,
  removeSummary,
  renamed,
  reviewSince,
  selectWt,
  shortId,
  sniff,
  snippet,
  splitPath,
  statusCounts,
  TREE_CAP,
  treeRows,
  trimSeps,
} from "./parse.ts";

Deno.test("parseWorktreeList", () => {
  const out = parseWorktreeList(
    "worktree /r/twilight\nHEAD abc123\nbranch refs/heads/master\n\n" +
      "worktree /r/twilight/.worktrees/x\nHEAD def456\ndetached\n",
  );
  assertEquals(out, [
    { path: "/r/twilight", head: "abc123", branch: "master" },
    { path: "/r/twilight/.worktrees/x", head: "def456", branch: "(detached)" },
  ]);
});

Deno.test("parseStatus counts entries and skips rename extra field", () => {
  const z = [
    "1 .M N... 100644 100644 100644 aaa bbb src/a.py",
    "2 R. N... 100644 100644 100644 aaa bbb R100 src/new.py",
    "src/old.py",
    "? scratch/notes.md",
  ].join("\0") + "\0";
  const { dirty, untracked, entries } = parseStatus(z);
  assertEquals(dirty, 3);
  assertEquals(untracked, ["scratch/notes.md"]);
  assertEquals(entries, [
    { xy: ".M", path: "src/a.py" },
    { xy: "R.", path: "src/new.py" },
    { xy: "??", path: "scratch/notes.md" },
  ]);
});

Deno.test("parseStatus empty", () => {
  assertEquals(parseStatus(""), { dirty: 0, untracked: [], entries: [] });
});

Deno.test("parseDiffHunks splits per hunk, keeps file header", () => {
  const diff = [
    "diff --git a/x.py b/x.py",
    "index aaa..bbb 100644",
    "--- a/x.py",
    "+++ b/x.py",
    "@@ -1,3 +1,4 @@",
    " one",
    "+added",
    " two",
    " three",
    "@@ -10,2 +11,2 @@ def f():",
    "-old",
    "+new",
    " tail",
    "",
  ].join("\n");
  const hunks = parseDiffHunks(diff);
  assertEquals(hunks.length, 2);
  assertEquals(hunks[0].startB, 1);
  assertEquals(hunks[1].startB, 11);
  assertEquals(hunks[1].header, "@@ -10,2 +11,2 @@ def f():");
  assertEquals(
    hunks[0].patch,
    "diff --git a/x.py b/x.py\nindex aaa..bbb 100644\n--- a/x.py\n+++ b/x.py\n" +
      "@@ -1,3 +1,4 @@\n one\n+added\n two\n three\n",
  );
});

Deno.test("parseDiffHunks empty diff", () => {
  assertEquals(parseDiffHunks(""), []);
});

Deno.test("lsof: pid ports, cwd join, dedupes v4+v6 and sorts", () => {
  const byPid = parseLsofPidPorts(
    "p100\nn*:7420\nn[::1]:5173\np200\nn127.0.0.1:7420\np300\nn/tmp/sock\n",
  );
  assertEquals(byPid.get("100"), [7420, 5173]);
  assertEquals(byPid.get("200"), [7420]);
  assertEquals(byPid.has("300"), false);
});

Deno.test("ownerWorktree: deepest match wins, no partial-segment match", () => {
  const paths = ["/Repos/edward", "/Repos/edward-wt/rom-1", "/Repos/twilight"];
  assertEquals(
    ownerWorktree("/Repos/edward-wt/rom-1/src", paths),
    "/Repos/edward-wt/rom-1",
  );
  assertEquals(ownerWorktree("/Repos/edward", paths), "/Repos/edward");
  assertEquals(ownerWorktree("/Repos/edward-other", paths), undefined);
  assertEquals(ownerWorktree("/elsewhere", paths), undefined);
});

Deno.test("removeSummary: all removed, singular and plural", () => {
  assertEquals(removeSummary(1, []), "removed 1 worktree");
  assertEquals(removeSummary(3, []), "removed 3 worktrees");
});

Deno.test("removeSummary: partial failure names the leftovers", () => {
  assertEquals(
    removeSummary(3, ["jake/a"]),
    "removed 2 worktrees · couldn't remove 1 worktree: jake/a",
  );
});

Deno.test("removeSummary: total failure drops the removed clause", () => {
  assertEquals(
    removeSummary(2, ["a", "b"]),
    "couldn't remove 2 worktrees: a, b",
  );
});

Deno.test("clampMenu: leaves a menu that fits where it was opened", () => {
  assertEquals(clampMenu(100, 100, 160, 200, 1440, 900), { x: 100, y: 100 });
});

Deno.test("clampMenu: flips up and left instead of overflowing", () => {
  assertEquals(clampMenu(1400, 850, 160, 200, 1440, 900), {
    x: 1240,
    y: 650,
  });
});

Deno.test("clampMenu: clamps when it fits on neither side", () => {
  assertEquals(clampMenu(10, 10, 160, 200, 100, 150), { x: 4, y: 4 });
});

Deno.test("discardPrompt: tracked files talk about changes", () => {
  assertEquals(
    discardPrompt("src/app.ts", false),
    "discard changes to src/app.ts?",
  );
});

Deno.test("discardPrompt: untracked files warn that it is a deletion", () => {
  assertEquals(
    discardPrompt("notes.md", true),
    "delete notes.md? it is untracked, so git cannot bring it back",
  );
});

Deno.test("remoteWebUrl: scp, ssh and https remotes become web urls", () => {
  const cases: [string, string | null][] = [
    [
      "git@github.com:podium-internal/twilight.git",
      "https://github.com/podium-internal/twilight",
    ],
    [
      "ssh://git@github.com/podium-internal/twilight.git",
      "https://github.com/podium-internal/twilight",
    ],
    [
      "https://github.com/podium-internal/twilight",
      "https://github.com/podium-internal/twilight",
    ],
    ["/Users/me/Repos/origin.git", null],
  ];
  for (const [input, want] of cases) {
    assertEquals(remoteWebUrl(input), want);
  }
});

Deno.test("trimSeps drops leading, trailing and doubled separators", () => {
  assertEquals(trimSeps(["-", "a", "-", "-", "b", "-"]), ["a", "-", "b"]);
  assertEquals(trimSeps(["-", "-"]), []);
  assertEquals(trimSeps(["a", "b"]), ["a", "b"]);
});

Deno.test("pool keeps input order, bounds concurrency, runs each item once", async () => {
  let live = 0, peak = 0;
  const runs: number[] = [];
  const out = await pool(3, [10, 20, 30, 40, 50, 60, 70], async (n, i) => {
    peak = Math.max(peak, ++live);
    runs.push(i);
    await new Promise((r) => setTimeout(r, n % 30));
    live--;
    return n * 2;
  });
  assertEquals(out, [20, 40, 60, 80, 100, 120, 140]);
  assertEquals(peak, 3);
  assertEquals(runs.toSorted((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6]);
});

Deno.test("pool handles empty, oversized limit, and never returns holes", async () => {
  assertEquals(await pool(4, [], (n) => Promise.resolve(n)), []);
  assertEquals(await pool(99, [1, 2], (n) => Promise.resolve(n * 3)), [3, 6]);
  // a limit of 0 must still process every item, not silently return holes
  assertEquals(await pool(0, [1, 2], (n) => Promise.resolve(n * 3)), [3, 6]);
});

Deno.test("limiter bounds concurrency across calls and frees a slot on throw", async () => {
  const gh = limiter(2);
  let live = 0, peak = 0;
  const job = (ms: number, fail = false) =>
    gh(async () => {
      peak = Math.max(peak, ++live);
      await new Promise((r) => setTimeout(r, ms));
      live--;
      if (fail) throw new Error("gh");
      return ms;
    });
  const first = [job(5, true), job(5)];
  const later = [job(1), job(1), job(1)];
  const out = await Promise.allSettled([...first, ...later]);
  assertEquals(out.map((o) => o.status), [
    "rejected",
    "fulfilled",
    "fulfilled",
    "fulfilled",
    "fulfilled",
  ]);
  assertEquals(peak, 2);
  assertEquals(live, 0);
});

// ---- fs-watch classifier ----

const ROOT = "/r";
// repo /r/twilight, one linked worktree under /r/twilight-wt, and a repo
// nested inside another repo
const OWNERS = new Map([
  ["/r/twilight", "/r/twilight"],
  ["/r/twilight-wt/feat", "/r/twilight"],
  ["/r/forest", "/r/forest"],
  ["/r/forest/vendor/inner", "/r/forest/vendor/inner"],
]);
const cls = (p: string) => classifyPath(p, ROOT, OWNERS);

Deno.test("classifyPath: ignored paths never reach a repo", () => {
  for (
    const p of [
      "/r/twilight/node_modules/x.js",
      "/r/twilight/a/b/node_modules/deep/c/node_modules/d.js",
      "/r/twilight/dist/app.js",
      "/r/twilight/target/debug/x",
      "/r/twilight/__pycache__/x.pyc",
      "/r/twilight/.git/objects/ab/cdef",
      "/r/twilight/.git/lfs/objects/aa",
      "/r/twilight/.git/index.lock",
      "/r/twilight/.git/refs/heads/main.lock",
      "/r/twilight/.DS_Store",
      "/r/twilight/src/a.py.swp",
      "/r/twilight/src/a.py~",
      "/r/twilight/src/.#a.py",
    ]
  ) {
    assertEquals(cls(p), { bucket: "ignore", repo: null, wt: null }, p);
  }
});

Deno.test("classifyPath: .git internals bucket as refs or index", () => {
  const refs = [
    "/r/twilight/.git/HEAD",
    "/r/twilight/.git/packed-refs",
    "/r/twilight/.git/MERGE_HEAD",
    "/r/twilight/.git/refs/heads/feat/x",
    // a linked worktree keeps its refs under .git/worktrees/<name>/
    "/r/twilight/.git/worktrees/feat/HEAD",
  ];
  for (const p of refs) {
    assertEquals(cls(p), { bucket: "refs", repo: "/r/twilight", wt: null }, p);
  }
  assertEquals(cls("/r/twilight/.git/index"), {
    bucket: "index",
    repo: "/r/twilight",
    wt: null,
  });
  // anything else under .git is still a change: dirty, not dropped
  assertEquals(cls("/r/twilight/.git/logs/HEAD"), {
    bucket: "refs",
    repo: "/r/twilight",
    wt: null,
  });
  assertEquals(cls("/r/twilight/.git/config"), {
    bucket: "worktree",
    repo: "/r/twilight",
    wt: null,
  });
});

Deno.test("classifyPath: worktree files map to their repo", () => {
  assertEquals(cls("/r/twilight/src/a.py"), {
    bucket: "worktree",
    repo: "/r/twilight",
    wt: "/r/twilight",
  });
  // a linked worktree lives outside the repo dir and reports the repo
  assertEquals(cls("/r/twilight-wt/feat/src/a.py"), {
    bucket: "worktree",
    repo: "/r/twilight",
    wt: "/r/twilight-wt/feat",
  });
  // nested repo wins over the repo containing it (longest prefix)
  assertEquals(cls("/r/forest/vendor/inner/src/x.ts"), {
    bucket: "worktree",
    repo: "/r/forest/vendor/inner",
    wt: "/r/forest/vendor/inner",
  });
  assertEquals(cls("/r/forest/vendor/other/x.ts"), {
    bucket: "worktree",
    repo: "/r/forest",
    wt: "/r/forest",
  });
});

Deno.test("classifyPath: directory events dirty the repo, never 'no match'", () => {
  // FSEvents coalescing reports a parent directory instead of leaf paths
  assertEquals(cls("/r/twilight/src"), {
    bucket: "worktree",
    repo: "/r/twilight",
    wt: "/r/twilight",
  });
  assertEquals(cls("/r/twilight"), {
    bucket: "worktree",
    repo: "/r/twilight",
    wt: "/r/twilight",
  });
  assertEquals(cls("/r/twilight/.git"), {
    bucket: "worktree",
    repo: "/r/twilight",
    wt: null,
  });
});

Deno.test("classifyPath: only working-tree files name a single worktree", () => {
  // the point of `wt`: a file in a linked worktree invalidates that worktree
  // alone, not the 29 others sharing the repo
  assertEquals(cls("/r/twilight-wt/feat/src/a.py").wt, "/r/twilight-wt/feat");
  assertEquals(cls("/r/twilight/src/a.py").wt, "/r/twilight");
  // but everything under .git is repo-wide and must stay that way: refs/heads
  // is shared, so one branch update moves ahead/behind for any worktree, and
  // .git/worktrees/<name>/ names a worktree without giving its path
  for (
    const p of [
      "/r/twilight/.git/HEAD",
      "/r/twilight/.git/refs/heads/feat/x",
      "/r/twilight/.git/worktrees/feat/HEAD",
      "/r/twilight/.git/index",
      "/r/twilight/.git/config",
    ]
  ) {
    assertEquals(cls(p).wt, null, p);
    assertEquals(cls(p).repo, "/r/twilight", p);
  }
});

Deno.test("classifyPath: unknown means rescan the root", () => {
  // ROOT itself: a new directory appeared directly under it
  assertEquals(cls("/r"), { bucket: "unknown", repo: null, wt: null });
  assertEquals(cls("/r/brand-new/README.md"), {
    bucket: "unknown",
    repo: null,
    wt: null,
  });
  // a bare repo is not a repo Forest tracks, so it reads as unknown
  assertEquals(cls("/r/mirror.git/refs/heads/main"), {
    bucket: "unknown",
    repo: null,
    wt: null,
  });
});

Deno.test("classifyPath: paths outside ROOT are dropped, not rescanned", () => {
  assertEquals(cls("/elsewhere/x"), { bucket: "ignore", repo: null, wt: null });
  // a sibling whose name merely starts with ROOT
  assertEquals(cls("/root-ish/x"), { bucket: "ignore", repo: null, wt: null });
  // ROOT's own path is never scanned for ignore segments
  assertEquals(
    classifyPath(
      "/build/twilight/src/a.py",
      "/build",
      new Map([[
        "/build/twilight",
        "/build/twilight",
      ]]),
    ),
    { bucket: "worktree", repo: "/build/twilight", wt: "/build/twilight" },
  );
});

Deno.test("classifyPath: sibling repo names are not confused", () => {
  const owners = new Map([["/r/book", "/r/book"], [
    "/r/bookish",
    "/r/bookish",
  ]]);
  assertEquals(classifyPath("/r/bookish/x", "/r", owners), {
    bucket: "worktree",
    repo: "/r/bookish",
    wt: "/r/bookish",
  });
  assertEquals(classifyPath("/r/book/x", "/r", owners), {
    bucket: "worktree",
    repo: "/r/book",
    wt: "/r/book",
  });
});

Deno.test("classifyPath: a trailing slash on root still matches", () => {
  assertEquals(classifyPath("/r/twilight/src/a.py", "/r/", OWNERS), {
    bucket: "worktree",
    repo: "/r/twilight",
    wt: "/r/twilight",
  });
  assertEquals(classifyPath("/r", "/r//", OWNERS), {
    bucket: "unknown",
    repo: null,
    wt: null,
  });
});

Deno.test("classifyPath: a repo named after an ignore dir is still watched", () => {
  const owners = new Map([["/r/build", "/r/build"], [
    "/r/target",
    "/r/target",
  ]]);
  assertEquals(classifyPath("/r/build/src/a.ts", "/r", owners), {
    bucket: "worktree",
    repo: "/r/build",
    wt: "/r/build",
  });
  assertEquals(classifyPath("/r/target/.git/HEAD", "/r", owners), {
    bucket: "refs",
    repo: "/r/target",
    wt: null,
  });
  // its own build output is still ignored
  assertEquals(classifyPath("/r/build/dist/a.js", "/r", owners), {
    bucket: "ignore",
    repo: null,
    wt: null,
  });
});

Deno.test("classifyPath: no owners yet means rescan, never silence", () => {
  // startup: the first publish() has not run, so nothing is known. Every
  // interesting path must fail safe to a root rescan.
  const none = new Map<string, string>();
  assertEquals(classifyPath("/r/twilight/src/a.py", "/r", none), {
    bucket: "unknown",
    repo: null,
    wt: null,
  });
  assertEquals(classifyPath("/r/twilight/.git/HEAD", "/r", none), {
    bucket: "unknown",
    repo: null,
    wt: null,
  });
});

// ---- diffSnapshots ----

const wt = (path: string, over: Partial<DiffWorktree> = {}): DiffWorktree => ({
  path,
  branch: "main",
  head: "abc",
  ahead: 0,
  behind: 0,
  dirty: 0,
  lastActivity: 100,
  remote: null,
  ...over,
});
const snap = (...repos: [string, DiffWorktree[]][]) =>
  new Map(repos.map(([path, worktrees]) => [path, { path, worktrees }]));

Deno.test("diffSnapshots: identical snapshots diverge nowhere", () => {
  const a = snap(["/r/one", [wt("/r/one"), wt("/r/one-wt")]], ["/r/two", [
    wt("/r/two"),
  ]]);
  const b = snap(["/r/one", [wt("/r/one"), wt("/r/one-wt")]], ["/r/two", [
    wt("/r/two"),
  ]]);
  assertEquals(diffSnapshots(a, b), []);
});

Deno.test("diffSnapshots: names the repo, the worktree and the field", () => {
  const live = snap(["/r/one", [wt("/r/one", { dirty: 0 })]]);
  const truth = snap(["/r/one", [wt("/r/one", { dirty: 3 })]]);
  assertEquals(diffSnapshots(live, truth), [{
    repo: "/r/one",
    worktree: "/r/one",
    field: "dirty",
    watch: 0,
    sweep: 3,
  }]);
});

Deno.test("diffSnapshots: every watched field is compared", () => {
  const live = snap(["/r/one", [wt("/r/one")]]);
  const truth = snap(["/r/one", [
    wt("/r/one", {
      branch: "feat",
      head: "def",
      ahead: 1,
      behind: 2,
      dirty: 3,
      lastActivity: 200,
      remote: "feat",
    }),
  ]]);
  assertEquals(diffSnapshots(live, truth).map((d) => d.field), [
    "branch",
    "head",
    "ahead",
    "behind",
    "dirty",
    "lastActivity",
    "remote",
  ]);
});

Deno.test("diffSnapshots: ports and pr never count as divergence", () => {
  // they come from the lsof and gh timers, not from fs events
  const live = snap(["/r/one", [
    { ...wt("/r/one"), ports: [3000], pr: { number: 7 } } as DiffWorktree,
  ]]);
  const truth = snap(["/r/one", [
    { ...wt("/r/one"), ports: [], pr: null } as DiffWorktree,
  ]]);
  assertEquals(diffSnapshots(live, truth), []);
});

Deno.test("diffSnapshots: worktree added and removed", () => {
  const one = snap(["/r/one", [wt("/r/one")]]);
  const two = snap(["/r/one", [wt("/r/one"), wt("/r/one-feat")]]);
  assertEquals(diffSnapshots(one, two), [{
    repo: "/r/one",
    worktree: "/r/one-feat",
    field: "worktreeAdded",
    watch: null,
    sweep: "/r/one-feat",
  }]);
  assertEquals(diffSnapshots(two, one), [{
    repo: "/r/one",
    worktree: "/r/one-feat",
    field: "worktreeRemoved",
    watch: "/r/one-feat",
    sweep: null,
  }]);
});

Deno.test("diffSnapshots: repo added and removed", () => {
  const one = snap(["/r/one", [wt("/r/one")]]);
  const two = snap(["/r/one", [wt("/r/one")]], ["/r/two", [wt("/r/two")]]);
  assertEquals(diffSnapshots(one, two), [{
    repo: "/r/two",
    worktree: null,
    field: "repoAdded",
    watch: null,
    sweep: "/r/two",
  }]);
  assertEquals(diffSnapshots(two, one), [{
    repo: "/r/two",
    worktree: null,
    field: "repoRemoved",
    watch: "/r/two",
    sweep: null,
  }]);
});

Deno.test("diffSnapshots: excluded repos are not judged", () => {
  // a repo touched during the sweep window disagrees for timing reasons; the
  // other repos in the same snapshot must still be checked
  const live = snap(["/r/hot", [wt("/r/hot", { lastActivity: 200 })]], [
    "/r/cold",
    [wt("/r/cold", { dirty: 0 })],
  ]);
  const truth = snap(["/r/hot", [wt("/r/hot", { lastActivity: 100 })]], [
    "/r/cold",
    [wt("/r/cold", { dirty: 3 })],
  ]);
  assertEquals(
    diffSnapshots(live, truth, new Set(["/r/hot"])).map((d) => [
      d.repo,
      d.field,
    ]),
    [["/r/cold", "dirty"]],
  );
  assertEquals(diffSnapshots(live, truth, new Set(["/r/hot", "/r/cold"])), []);
});

Deno.test("diffSnapshots: NaN does not diverge against itself", () => {
  // ahead/behind are .map(Number), lastActivity is Number(...): both can be
  // NaN, and `!==` would re-fire every sweep and never heal
  const live = snap(["/r/one", [wt("/r/one", { ahead: NaN, behind: 1 })]]);
  const truth = snap(["/r/one", [wt("/r/one", { ahead: NaN, behind: NaN })]]);
  assertEquals(diffSnapshots(live, truth).map((d) => d.field), ["behind"]);
});

// ---- rateWindow ----

Deno.test("rateWindow: counts the window and forgets what falls out", () => {
  const w = rateWindow(1000, 10); // 100 ms slots
  for (let t = 0; t < 500; t += 100) w.add(10_000 + t);
  assertEquals(w.count(10_400), 5);
  // a second past the first add, only the later four slots are still inside
  assertEquals(w.count(11_000), 4);
  // and with no further adds it decays to zero on time alone
  assertEquals(w.count(11_500), 0);
});

Deno.test("rateWindow: add returns the live count, slots are reused", () => {
  const w = rateWindow(1000, 10);
  assertEquals(w.add(0), 1);
  assertEquals(w.add(0), 2);
  // same ring slot one full window later: the stale count must not be added to
  assertEquals(w.add(1000), 1);
  assertEquals(w.add(1900), 2);
});

// ---- hotBackoff ----

const HOT = (st: Parameters<typeof hotBackoff>[0], hits: number, now: number) =>
  hotBackoff(st, hits, now, 10, 30_000);

Deno.test("hotBackoff: a quiet repo runs immediately and stays stateless", () => {
  assertEquals(HOT(undefined, 0, 0), { run: true, state: undefined });
  assertEquals(HOT(undefined, 9, 0), { run: true, state: undefined });
});

Deno.test("hotBackoff: past the threshold the interval doubles to the cap", () => {
  let now = 0;
  let st = HOT(undefined, 10, now).state;
  assertEquals(st, { intervalMs: 1000, nextAt: 1000 });
  for (const want of [2000, 4000, 8000, 16_000, 30_000, 30_000]) {
    now = st!.nextAt;
    const d = HOT(st, 20, now);
    assertEquals(d.run, true); // delayed, never dropped
    st = d.state;
    assertEquals(st!.intervalMs, want);
  }
});

Deno.test("hotBackoff: before its slot a hot repo is deferred, not dropped", () => {
  const st = { intervalMs: 4000, nextAt: 5000 };
  assertEquals(HOT(st, 20, 4999), { run: false, state: st });
  assertEquals(HOT(st, 20, 5000).run, true);
});

Deno.test("hotBackoff: a late look is not a quiet one", () => {
  // owed at 5000, asked at 9000: the repo was still dirty the whole time, so
  // this is deferral catching up, not calm. It must keep doubling.
  const st = { intervalMs: 4000, nextAt: 5000 };
  assertEquals(HOT(st, 20, 9000).state, { intervalMs: 8000, nextAt: 17_000 });
});

Deno.test("backoffOver: one quiet interval past the owed slot", () => {
  const st = { intervalMs: 4000, nextAt: 5000 };
  assertEquals(backoffOver(st, 8999), false);
  assertEquals(backoffOver(st, 9000), true);
});

Deno.test("rateWindow: a clock jump forward empties the window, backward is not in it", () => {
  const w = rateWindow(1000, 10);
  for (let t = 0; t < 500; t += 100) w.add(10_000 + t);
  // laptop sleep: hours later nothing is in the trailing second
  assertEquals(w.count(10_000 + 8 * 3600_000), 0);
  // and a clock stepped backwards must not count those slots as "in window"
  assertEquals(w.count(10_000 - 8 * 3600_000), 0);
  // an add after the backward step starts a fresh count
  assertEquals(w.add(1000), 1);
});

// ---- agent interface ----

Deno.test("statusCounts: staged/modified from xy, untracked separate", () => {
  const entries = [
    { xy: ".M" },
    { xy: "R." },
    { xy: "??" },
  ];
  assertEquals(statusCounts(entries), { staged: 1, modified: 1, untracked: 1 });
});

Deno.test("statusCounts: a conflict is modified, never staged", () => {
  assertEquals(statusCounts([{ xy: "UU" }]), {
    staged: 0,
    modified: 1,
    untracked: 0,
  });
});

Deno.test("statusCounts: untracked only", () => {
  assertEquals(statusCounts([{ xy: "??" }, { xy: "??" }]), {
    staged: 0,
    modified: 0,
    untracked: 2,
  });
});

Deno.test("parseUpstreamTrack: gone branches, ahead and bare lines ignored", () => {
  const out = "feat/x [gone]\nmain\nfeat/y [ahead 2]\n";
  assertEquals(parseUpstreamTrack(out), new Set(["feat/x"]));
});

Deno.test("ciSummary: empty input", () => {
  assertEquals(ciSummary([]), { state: null, failing: [] });
});

Deno.test("ciSummary: all success is pass", () => {
  assertEquals(
    ciSummary([
      { name: "build", conclusion: "SUCCESS" },
      { context: "ci/test", state: "SUCCESS" },
    ]),
    { state: "pass", failing: [] },
  );
});

Deno.test("ciSummary: one failure fails and names it", () => {
  assertEquals(
    ciSummary([
      { name: "build", conclusion: "SUCCESS" },
      { name: "lint", conclusion: "FAILURE" },
    ]),
    { state: "fail", failing: ["lint"] },
  );
});

Deno.test("ciSummary: one queued is pending", () => {
  assertEquals(
    ciSummary([
      { name: "build", conclusion: "SUCCESS" },
      { name: "deploy", status: "QUEUED" },
    ]),
    { state: "pending", failing: [] },
  );
});

Deno.test("ciSince: takes the latest completedAt among the failing checks", () => {
  assertEquals(
    ciSince([
      {
        name: "build",
        conclusion: "SUCCESS",
        completedAt: "2026-01-01T00:00:00Z",
      },
      {
        name: "lint",
        conclusion: "FAILURE",
        completedAt: "2026-01-02T00:00:00Z",
      },
    ], "fail"),
    Date.parse("2026-01-02T00:00:00Z"),
  );
});

Deno.test("ciSince: falls back to startedAt, then createdAt, then null", () => {
  assertEquals(
    ciSince([{
      name: "deploy",
      status: "QUEUED",
      startedAt: "2026-01-01T00:00:00Z",
    }], "pending"),
    Date.parse("2026-01-01T00:00:00Z"),
  );
  assertEquals(
    ciSince([{
      context: "ci/legacy",
      state: "PENDING",
      createdAt: "2026-01-01T00:00:00Z",
    }], "pending"),
    Date.parse("2026-01-01T00:00:00Z"),
  );
  assertEquals(ciSince([{ name: "build" }], "pass"), null);
  assertEquals(ciSince([], "pass"), null);
});

Deno.test("ciSince: an in-progress check's Go zero-time completedAt is not mistaken for a real time", () => {
  assertEquals(
    ciSince([{
      name: "build",
      status: "IN_PROGRESS",
      completedAt: "0001-01-01T00:00:00Z",
      startedAt: "2026-01-01T00:00:00Z",
    }], "pending"),
    Date.parse("2026-01-01T00:00:00Z"),
  );
});

Deno.test("reviewSince: latest matching review, or null if none match", () => {
  assertEquals(
    reviewSince([
      { state: "COMMENTED", submittedAt: "2026-01-01T00:00:00Z" },
      { state: "APPROVED", submittedAt: "2026-01-02T00:00:00Z" },
    ], "APPROVED"),
    Date.parse("2026-01-02T00:00:00Z"),
  );
  assertEquals(reviewSince([{ state: "COMMENTED" }], "APPROVED"), null);
  assertEquals(reviewSince([{ state: "APPROVED" }], ""), null);
});

Deno.test("approvals: distinct reviewers by latest verdict, comments ignored", () => {
  const a = { login: "a" }, b = { login: "b" };
  assertEquals(
    approvals([
      { author: a, state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z" },
      { author: a, state: "COMMENTED", submittedAt: "2026-01-02T00:00:00Z" },
      { author: b, state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z" },
      {
        author: b,
        state: "CHANGES_REQUESTED",
        submittedAt: "2026-01-03T00:00:00Z",
      },
    ]),
    1,
  );
  assertEquals(approvals([]), 0);
});

Deno.test("prCard: verdicts outrank comments, author and empty bodies drop out", () => {
  const t = (m: number) => `2026-01-01T00:${String(m).padStart(2, "0")}:00Z`;
  const c = prCard({
    author: { login: "me" },
    reviewRequests: {
      nodes: [
        { requestedReviewer: { login: "bob" } },
        {
          requestedReviewer: { name: "team" },
        },
        { requestedReviewer: { login: "ann" } },
        { requestedReviewer: null },
        {
          requestedReviewer: null,
        },
      ],
    },
    reviews: {
      nodes: [
        {
          author: { login: "ann" },
          state: "COMMENTED",
          submittedAt: t(3),
          url: "r3",
          body: "",
        },
        {
          author: { login: "ann" },
          state: "APPROVED",
          submittedAt: t(1),
          url: "r1",
          body: "ok",
        },
        {
          author: { login: "me" },
          state: "COMMENTED",
          submittedAt: t(2),
          url: "r2",
          body: "",
        },
        {
          author: { login: "bot" },
          state: "DISMISSED",
          submittedAt: t(4),
          url: "r4",
          body: "",
        },
      ],
    },
    comments: {
      nodes: [{
        author: null,
        body: "<!-- x -->\n## :tada: **Hi** [there](u)",
        url: "c1",
        createdAt: t(5),
      }],
    },
    reviewThreads: {
      nodes: [{
        isResolved: false,
        path: "a.ts",
        line: null,
        originalLine: 9,
        comments: {
          totalCount: 3,
          nodes: [{
            author: { login: "codex" },
            body: "![P1 Badge](x) fix",
            url: "d1",
            createdAt: t(0),
          }],
        },
        last: { nodes: [{ author: { login: "me" } }] },
      }],
    },
    commits: {
      nodes: [{
        commit: {
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  name: "ci",
                  status: "IN_PROGRESS",
                  startedAt: t(1),
                  completedAt: "0001-01-01T00:00:00Z",
                  isRequired: true,
                  detailsUrl: "j1",
                },
                { name: "skip", status: "COMPLETED", conclusion: "SKIPPED" },
                {
                  context: "legacy",
                  state: "ERROR",
                  createdAt: t(2),
                  targetUrl: "s1",
                },
              ],
            },
          },
        },
      }],
    },
  });
  assertEquals(c.reviews, [{
    login: "ann",
    state: "APPROVED",
    at: Date.parse(t(1)),
    url: "r1",
  }]);
  assertEquals(c.awaiting, ["bob", "team", "ghost"]);
  assertEquals(c.comments.map((x) => [x.login, x.body, x.review]), [
    ["ghost", "Hi there", false],
    ["ann", "ok", true],
  ]);
  assertEquals(c.threads[0], {
    path: "a.ts",
    line: 9,
    login: "codex",
    body: "fix",
    tag: "P1",
    url: "d1",
    at: Date.parse(t(0)),
    replies: 2,
    lastBy: "me",
    resolved: false,
  });
  assertEquals(
    c.checks.map((x) => [x.name, x.bucket, x.required, x.completedAt]),
    [
      ["ci", "pending", true, null],
      ["skip", "skipping", false, null],
      ["legacy", "fail", false, Date.parse(t(2))],
    ],
  );
  assertEquals(snippet(""), "");
  assertEquals(snippet("**a**  b\n\n  c"), "a b\nc");
  // no baseRef in the fixture: the vs-base counts fall back to null so the UI
  // can keep using its local ones.
  assertEquals([c.ahead, c.behind], [null, null]);
  const cmp = prCard({ baseRef: { compare: { aheadBy: 6, behindBy: 1 } } });
  assertEquals([cmp.ahead, cmp.behind], [6, 1]);
});

Deno.test("parsePs reads etime, cpu, rss and the whole args tail", () => {
  const ps = parsePs([
    "  1     0     05:12   0.0  1024 /sbin/launchd",
    "283     1  2-03:04:05  1.5 45056 /opt/bin/deno run -A main.ts",
    "bad line",
  ].join("\n"));
  assertEquals(ps.size, 2);
  assertEquals(ps.get(283), {
    ppid: 1,
    up: ((2 * 24 + 3) * 60 + 4) * 60 + 5,
    cpu: 1.5,
    rss: 45056,
    args: "/opt/bin/deno run -A main.ts",
  });
  assertEquals(ps.get(1)!.up, 312);
});

Deno.test("procsByCwd: listeners always show; MCP servers, shells and wrappers hide; a parent folds into its only child", () => {
  const byPid = parseLsofPidPorts(
    ["p10", "n*:5173", "p50", "n*:4000", ""].join("\n"),
  );
  const cwds = [
    "p10",
    "cnode",
    "n/r/forest",
    "p20",
    "cdeno",
    "n/r/forest",
    "p21",
    "cdeno",
    "n/r/forest",
    "p30",
    "ctsc",
    "n/r/forest",
    "p40",
    "czsh",
    "n/r/forest",
    "p41",
    "cclaude",
    "n/r/forest",
    "p42",
    "cdeno",
    "n/r/forest",
    "p43",
    "czsh",
    "n/r/forest",
    "p44",
    "ctsc",
    "n/r/forest",
    "p50",
    "czsh",
    "n/r/other",
    "",
  ].join("\n");
  const row = (ppid: number, args: string) => ({
    ppid,
    up: 60,
    cpu: 0.4,
    rss: 10240,
    args,
  });
  const ps = new Map([
    [10, row(1, "/n/bin/node /r/forest/vite.js --port 5173")],
    [20, row(1, "/bin/deno task start")],
    [21, row(20, "/bin/deno run -A main.ts")],
    [30, row(1, "/bin/tsc --watch")],
    [40, row(1, "-zsh")],
    [41, row(1, "/x/claude")],
    [42, row(41, "/bin/deno run mcp.ts")],
    [43, row(41, "/bin/zsh -c test")],
    [44, row(43, "/bin/tsc -w")],
    [50, row(1, "-zsh")],
  ]);
  const rules = {
    skip: new Set(["zsh", "claude"]),
    agents: new Set(["claude"]),
    shells: new Set(["zsh"]),
  };
  const got = procsByCwd(byPid, cwds, ps, 1_000_000, rules);
  assertEquals(
    got.get("/r/forest")!.map((p) => [p.pid, p.command, p.ports]),
    [
      [10, "node vite.js --port 5173", [5173]],
      [21, "deno run -A main.ts", []],
      [30, "tsc --watch", []],
      [44, "tsc -w", []],
    ],
  );
  assertEquals(got.get("/r/forest")![0].since, 1_000_000 - 60_000);
  assertEquals(got.get("/r/forest")![0].mb, 10);
  assertEquals(got.get("/r/forest")![0].cpu, 0);
  assertEquals(got.get("/r/other")!.map((p) => p.pid), [50]);
});

const WT_ROWS = [
  { path: "/r/a", branch: "feat/x", repo: "appA" },
  { path: "/r/b", branch: "feat/xy", repo: "appB" },
  { path: "/r/c", branch: "main", repo: "appC" },
];

Deno.test("parseOpenInput handles line, col, file url, quotes, stack frame", () => {
  assertEquals(parseOpenInput("/a/b.ts"), { path: "/a/b.ts", line: 0 });
  assertEquals(parseOpenInput("/a/b.ts:42"), { path: "/a/b.ts", line: 42 });
  assertEquals(parseOpenInput("/a/b.ts:42:7"), { path: "/a/b.ts", line: 42 });
  assertEquals(parseOpenInput('"/a/b.ts:42"'), { path: "/a/b.ts", line: 42 });
  assertEquals(parseOpenInput("'/a/b.ts'"), { path: "/a/b.ts", line: 0 });
  assertEquals(parseOpenInput("`/a/b.ts`"), { path: "/a/b.ts", line: 0 });
  assertEquals(
    parseOpenInput("at Object.<anonymous> (/a/b.ts:42:7)"),
    { path: "/a/b.ts", line: 42 },
  );
  assertEquals(parseOpenInput("(/a/b.ts:42:7)"), { path: "/a/b.ts", line: 42 });
  assertEquals(
    parseOpenInput("file:///a/b%20c.ts:42"),
    { path: "/a/b c.ts", line: 42 },
  );
  assertEquals(parseOpenInput("~/repo/b.ts"), { path: "~/repo/b.ts", line: 0 });
  assertEquals(parseOpenInput("  /a/b.ts  "), { path: "/a/b.ts", line: 0 });
});

Deno.test("isLocalRequest rejects LAN address and foreign Host", () => {
  assertEquals(isLocalRequest("127.0.0.1", "localhost:38471"), true);
  assertEquals(isLocalRequest("127.0.0.1", "forest-app.localhost"), true);
  assertEquals(isLocalRequest("::1", "127.0.0.1:38471"), true);
  assertEquals(isLocalRequest("::ffff:127.0.0.1", "[::1]:38471"), true);
  assertEquals(isLocalRequest("192.168.1.5", "localhost"), false);
  assertEquals(isLocalRequest("127.0.0.1", "evil.example.com"), false);
  assertEquals(isLocalRequest("127.0.0.1", null), false);
  assertEquals(isLocalRequest("127.0.0.1", ""), false);
  assertEquals(isLocalRequest("127.0.0.1", "not a host!!"), false);
});

Deno.test("selectWt: exact path wins over any text match", () => {
  assertEquals(selectWt("/r/c", WT_ROWS), { wt: WT_ROWS[2] });
});

Deno.test("selectWt: a nested path resolves to its worktree", () => {
  assertEquals(selectWt("/r/a/src/main.ts", WT_ROWS), { wt: WT_ROWS[0] });
});

Deno.test("selectWt: a trailing slash still resolves", () => {
  assertEquals(selectWt("/r/a/", WT_ROWS), { wt: WT_ROWS[0] });
});

Deno.test("selectWt: zero matches", () => {
  assertEquals(selectWt("nomatch", WT_ROWS), { candidates: [] });
});

Deno.test("selectWt: two matches", () => {
  assertEquals(selectWt("feat", WT_ROWS), {
    candidates: [WT_ROWS[0], WT_ROWS[1]],
  });
});

Deno.test("selectWt: one match", () => {
  assertEquals(selectWt("main", WT_ROWS), { wt: WT_ROWS[2] });
});

Deno.test("qbool: parses string and boolean forms, rejects garbage", () => {
  assertEquals(qbool.parse("false"), false);
  assertEquals(qbool.parse("true"), true);
  assertEquals(qbool.parse(true), true);
  assertThrows(() => qbool.parse("x"));
});

Deno.test("qnum: coerces to a non-negative int", () => {
  assertEquals(qnum.parse("3"), 3);
  assertEquals(qnum.parse(3), 3);
  assertThrows(() => qnum.parse(""));
});

Deno.test("TREE_CAP: a sane walk cap", () => {
  assertEquals(TREE_CAP, 5000);
});

Deno.test("treeRows: folders first, only open folders expand", () => {
  const paths = ["b.txt", "src/z.ts", "src/lib/a.ts", "a.md"];
  const names = (open: Record<string, boolean>) =>
    treeRows(paths, open).map((r) => `${r.depth}:${r.name}${r.dir ? "/" : ""}`);
  assertEquals(names({}), ["0:src/", "0:a.md", "0:b.txt"]);
  assertEquals(names({ src: true, "src/lib": true }), [
    "0:src/",
    "1:lib/",
    "2:a.ts",
    "1:z.ts",
    "0:a.md",
    "0:b.txt",
  ]);
  assertEquals(treeRows(paths, { src: true })[1].path, "src/lib");
});

Deno.test("treeRows: unloaded dirs render as folders, sorted with folders", () => {
  const rows = treeRows(["a.md", "docs/x.md"], { docs: true }, [
    "dist",
    "docs",
  ]);
  assertEquals(rows.map((r) => `${r.depth}:${r.name}${r.dir ? "/" : ""}`), [
    "0:dist/",
    "0:docs/",
    "1:x.md",
    "0:a.md",
  ]);
});

Deno.test("parseIgnored: drops folders listed only for their ignored contents", () => {
  assertEquals(
    parseIgnored([
      "build/",
      "node_modules/",
      "onlyds/",
      "onlyds/.DS_Store",
      "pkg/",
      "pkg/node_modules/",
      ".env",
    ]),
    {
      files: ["onlyds/.DS_Store", ".env"],
      dirs: ["build", "node_modules", "pkg/node_modules"],
    },
  );
});

Deno.test("isIgnoredPath: exact entries and anything under an ignored folder", () => {
  const ignored = ["docs", ".DS_Store"];
  assertEquals(isIgnoredPath("docs", ignored), true);
  assertEquals(isIgnoredPath("docs/plans/a.md", ignored), true);
  assertEquals(isIgnoredPath(".DS_Store", ignored), true);
  assertEquals(isIgnoredPath("docsite/a.md", ignored), false);
  assertEquals(isIgnoredPath("src/.DS_Store", ignored), false);
});

Deno.test("ancestorDirs: every parent folder, none for root files", () => {
  assertEquals([...ancestorDirs(["a/b/c.ts", "x.ts"])], ["a", "a/b"]);
});

Deno.test("sniff: UTF-16 BOMs, NUL means binary, else UTF-8", () => {
  const b = (...x: number[]) => new Uint8Array(x);
  assertEquals(sniff(new TextEncoder().encode("hello")), "utf-8");
  assertEquals(sniff(b()), "utf-8");
  assertEquals(sniff(b(1, 0, 2)), "binary");
  assertEquals(sniff(b(0xff, 0xfe, 0x68, 0)), "utf-16le");
  assertEquals(sniff(b(0xfe, 0xff, 0, 0x68)), "utf-16be");
  assertEquals(sniff(b(0xef, 0xbb, 0xbf, 0x68)), "utf-8");
});

Deno.test("normPath expands ~, ~/ and a missing slash", () => {
  assertEquals(normPath("~", "/h"), "/h");
  assertEquals(normPath("~/Documents/", "/h"), "/h/Documents");
  assertEquals(normPath("~Documents", "/h"), "/h/Documents");
  assertEquals(normPath("src//a.ts", "/h"), "src/a.ts");
});

Deno.test("parseGrep: NUL-separated fields survive colons, capped by limit", () => {
  const out = "a:b.txt\x0012\x00  key: value \nsrc/x.ts\x003\x00key\n";
  assertEquals(parseGrep(out), [
    { path: "a:b.txt", line: 12, text: "key: value" },
    { path: "src/x.ts", line: 3, text: "key" },
  ]);
  assertEquals(parseGrep(out, 1).length, 1);
  assertEquals(parseGrep(""), []);
});

Deno.test("prStatus: the next blocker wins, in fix order", () => {
  const base = {
    state: "OPEN",
    stateSince: 1,
    isDraft: false,
    queue: null as { position: number } | null,
    mergeState: "BLOCKED",
    mergeable: "MERGEABLE",
    reviewDecision: "REVIEW_REQUIRED",
    ci: { state: "pending" as string | null },
    ciSince: 2,
    reviewSince: 3,
  };
  const st = (o: Partial<typeof base>) => {
    const { tone, glyph, label, since } = prStatus({ ...base, ...o });
    return [tone, glyph, label, since];
  };
  assertEquals(st({ state: "MERGED" }), ["done", "", "Merged", 1]);
  assertEquals(st({ state: "CLOSED" }), ["off", "", "Closed", 1]);
  assertEquals(st({ isDraft: true }), ["off", "", "Draft", 1]);
  assertEquals(st({ queue: { position: 2 } }), [
    "ok",
    "",
    "In merge queue",
    1,
  ]);
  assertEquals(st({ mergeable: "CONFLICTING" }), [
    "bad",
    "conflict",
    "Conflicts",
    1,
  ]);
  assertEquals(st({ mergeState: "DIRTY" }), [
    "bad",
    "conflict",
    "Conflicts",
    1,
  ]);
  assertEquals(st({ reviewDecision: "CHANGES_REQUESTED" }), [
    "bad",
    "changes",
    "Changes requested",
    3,
  ]);
  assertEquals(st({ ci: { state: "fail" } }), [
    "bad",
    "fail",
    "Checks failing",
    2,
  ]);
  assertEquals(st({ mergeState: "CLEAN", reviewDecision: "APPROVED" }), [
    "ok",
    "",
    "Ready to merge",
    3,
  ]);
  assertEquals(st({ mergeState: "UNSTABLE", reviewDecision: "" }), [
    "ok",
    "",
    "Ready to merge",
    1,
  ]);
  assertEquals(st({ mergeState: "BEHIND" }), [
    "bad",
    "behind",
    "Behind base",
    1,
  ]);
  assertEquals(st({}), ["ask", "", "Needs review", 1]);
  assertEquals(st({ reviewDecision: "APPROVED" }), [
    "warn",
    "",
    "Checks running",
    2,
  ]);
  assertEquals(st({ reviewDecision: "APPROVED", ci: { state: "pass" } }), [
    "bad",
    "",
    "Blocked by branch rules",
    1,
  ]);
  assertEquals(
    st({ mergeState: "UNKNOWN", reviewDecision: "", ci: { state: null } }),
    ["warn", "", "Checking", 1],
  );
});

Deno.test("byteClass/byteChar: hexyl classes at every boundary", () => {
  const cases: [number, string, string][] = [
    [0x00, "nul", "⋄"],
    [0x08, "ctl", "•"],
    [0x09, "ws", "_"],
    [0x0d, "ws", "_"],
    [0x0e, "ctl", "•"],
    [0x20, "ws", "_"],
    [0x21, "txt", "!"],
    [0x7e, "txt", "~"],
    [0x7f, "ctl", "•"],
    [0x80, "hi", "×"],
    [0xff, "hi", "×"],
  ];
  for (const [b, cls, ch] of cases) {
    assertEquals([byteClass(b), byteChar(b)], [cls, ch], `0x${b.toString(16)}`);
  }
});

Deno.test("rawUrl: basename segment, everything encoded", () => {
  assertEquals(
    rawUrl("/r/wt", "docs/a b (1).pdf"),
    "/api/raw/a%20b%20(1).pdf?wt=%2Fr%2Fwt&path=docs%2Fa%20b%20(1).pdf",
  );
});

Deno.test("decodeChunk: any chunking decodes like the whole file", () => {
  const utf8 = new TextEncoder().encode("a\r\nñ🌲\r\nz\r");
  const u16 = new Uint8Array([
    0xff,
    0xfe,
    0x68,
    0,
    0x0d,
    0,
    0x0a,
    0,
    0x3d,
    0xd8,
    0x32,
    0xdf,
  ]);
  for (const [enc, bytes] of [["utf-8", utf8], ["utf-16le", u16]] as const) {
    const whole = new TextDecoder(enc).decode(bytes);
    for (let size = 1; size <= bytes.length; size++) {
      const s = { dec: new TextDecoder(enc), carry: "" };
      let out = "";
      for (let off = 0; off < bytes.length; off += size) {
        const end = Math.min(off + size, bytes.length);
        const last = end === bytes.length;
        const piece = decodeChunk(s, bytes.subarray(off, end), last);
        assert(last || !piece.endsWith("\r"), `CR split at ${end}`);
        out += piece;
      }
      assertEquals(out, whole, `${enc} in ${size}-byte chunks`);
    }
  }
});

import { edges, facts, snoozeKey } from "./parse.ts";
import type { Pr, Repo } from "./types.ts";
import { GH_CARD, repo, worktree } from "./fixtures.ts";

const CTX = {
  now: 10 * 86_400_000,
  ciStuckMin: 30,
  halfDoneMin: 15,
  staleDirtyDays: 3,
  unpushedHours: 24,
};
const W = "/r/forest-feat";
const pr = (over: Partial<Pr> = {}): Pr => ({
  number: 7,
  url: "https://github.com/x/y/pull/7",
  state: "OPEN",
  stateSince: 0,
  title: "Add the thing",
  isDraft: false,
  baseRefName: "main",
  reviewDecision: "",
  mergeable: "MERGEABLE",
  mergeState: "BLOCKED",
  autoMerge: false,
  queue: null,
  ci: { state: "pending", failing: [] },
  ciSince: CTX.now,
  reviewSince: null,
  approvals: 0,
  card: null,
  detailAt: 1,
  ...over,
});
const prSnap = (p: Pr | null, over: Partial<Repo> = {}) => [
  repo({
    prListed: true,
    worktrees: [
      worktree({ path: W, branch: "feat", lastActivity: CTX.now, pr: p }),
    ],
    ...over,
  }),
];
const kinds = (a: Repo[], b: Repo[]) =>
  edges(facts(a, CTX), facts(b, CTX)).map((d) => d.kind).sort();
const EMPTY = { active: new Map(), known: new Set<string>() };

Deno.test("edges: first snapshot is a silent baseline", () => {
  const s = prSnap(pr({ ci: { state: "fail", failing: ["test"] } }), {
    prError: "boom",
  });
  assertEquals(edges(EMPTY, facts(s, CTX)), []);
});

Deno.test("edges: pr list arriving late does not fire pr-opened", () => {
  assertEquals(kinds(prSnap(null, { prListed: false }), prSnap(pr())), []);
  assertEquals(kinds(prSnap(null), prSnap(pr({ detailAt: null }))), [
    "pr-opened",
  ]);
});

Deno.test("edges: first card fetch does not fire new-comment", () => {
  const card = (urls: string[]) => ({
    ...prCard(JSON.parse(GH_CARD)),
    comments: urls.map((url) => ({
      login: url.endsWith("me") ? "jake" : "octo",
      body: "hi",
      url,
      at: 1,
      review: false,
    })),
  });
  assertEquals(
    kinds(prSnap(pr({ detailAt: null })), prSnap(pr({ card: card(["u1"]) }))),
    [],
  );
  assertEquals(kinds(prSnap(pr()), prSnap(pr({ card: card(["u1"]) }))), []);
  assertEquals(
    kinds(
      prSnap(pr({ card: card(["u1"]) })),
      prSnap(pr({ card: card(["u1", "u2", "u-me"]) })),
    ),
    ["new-comment"],
  );
});

Deno.test("edges: ready-to-merge subsumes ci-passed and approved", () => {
  const ready = {
    reviewDecision: "APPROVED" as const,
    approvals: 1,
    mergeState: "CLEAN",
    ci: { state: "pass" as const, failing: [] },
  };
  assertEquals(kinds(prSnap(pr()), prSnap(pr(ready))), ["ready-to-merge"]);
  assertEquals(kinds(prSnap(pr()), prSnap(pr({ ...ready, autoMerge: true }))), [
    "approved",
    "automerge-changed",
    "ci-passed",
  ]);
});

Deno.test("edges: queued fires entering the queue, dequeued only if still open", () => {
  const q = { queue: { position: 1, state: "QUEUED" } };
  assertEquals(kinds(prSnap(pr()), prSnap(pr(q))), ["queued"]);
  assertEquals(kinds(prSnap(pr(q)), prSnap(pr(q))), []);
  assertEquals(kinds(prSnap(pr(q)), prSnap(pr())), ["dequeued"]);
  assertEquals(kinds(prSnap(pr(q)), prSnap(pr({ state: "MERGED" }))), [
    "merged-deletable",
    "pr-merged",
  ]);
});

Deno.test("edges: ci-failed fires again when a new check fails", () => {
  const fail = (failing: string[]) => pr({ ci: { state: "fail", failing } });
  assertEquals(kinds(prSnap(pr()), prSnap(fail(["a"]))), ["ci-failed"]);
  assertEquals(kinds(prSnap(fail(["a"])), prSnap(fail(["a"]))), []);
  assertEquals(kinds(prSnap(fail(["a"])), prSnap(fail(["b", "a"]))), [
    "ci-failed",
  ]);
});

Deno.test("edges: optional failing checks fire ci-failed-optional", () => {
  const check = (name: string, required: boolean) => ({
    name,
    bucket: "fail" as const,
    required,
    url: "",
    startedAt: null,
    completedAt: null,
  });
  const card = {
    ...prCard(JSON.parse(GH_CARD)),
    comments: [],
    threads: [],
    checks: [check("lint", false), check("test", true)],
  };
  const fail = (failing: string[], c: PrCard | null = card) =>
    pr({ card: c, ci: { state: "fail", failing } });
  assertEquals(kinds(prSnap(pr({ card })), prSnap(fail(["lint"]))), [
    "ci-failed-optional",
  ]);
  assertEquals(kinds(prSnap(pr({ card })), prSnap(fail(["test", "lint"]))), [
    "ci-failed",
    "ci-failed-optional",
  ]);
  assertEquals(kinds(prSnap(pr()), prSnap(fail(["lint"], null))), [
    "ci-failed",
  ]);
});

Deno.test("facts: titles name the repo and PR number", () => {
  const titles = (p: Pr | null) =>
    [...facts(prSnap(p), CTX).active.values()].map((d) => d.title);
  assert(titles(pr()).includes("PR opened: forest #7"));
  assert(titles(null).includes("Worktree added: forest · forest-feat"));
});

Deno.test("edges: a failing check recovering does not refire ci-failed", () => {
  const fail = (failing: string[]) => pr({ ci: { state: "fail", failing } });
  assertEquals(kinds(prSnap(fail(["a", "b"])), prSnap(fail(["a"]))), []);
});

Deno.test("edges: dismissed approval does not refire approved", () => {
  const ok = pr({ reviewDecision: "APPROVED", approvals: 2 });
  assertEquals(kinds(prSnap(ok), prSnap({ ...ok, approvals: 1 })), []);
  assertEquals(kinds(prSnap(pr()), prSnap(ok)), ["approved"]);
});

Deno.test("edges: falling kinds fire on loss, not on repo vanish", () => {
  const up = [repo({ worktrees: [worktree({ path: W, ports: [3000] })] })];
  assertEquals(kinds(up, [repo({ worktrees: [worktree({ path: W })] })]), [
    "server-died",
  ]);
  assertEquals(kinds(up, [repo()]), ["wt-removed"]);
  assertEquals(kinds([repo()], up), ["wt-added"]);
  assertEquals(kinds(up, []), []);
});

Deno.test("edges: branch-switched ignores a detour through a rebase", () => {
  const at = (branch: string, state: "rebase" | null = null) => [
    repo({
      worktrees: [worktree({ path: W, branch, state, lastActivity: CTX.now })],
    }),
  ];
  assertEquals(kinds(at("feat"), at("other")), ["branch-switched"]);
  assertEquals(kinds(at("feat"), at("(detached)", "rebase")), []);
  assertEquals(kinds(at("(detached)", "rebase"), at("feat")), []);
});

Deno.test("edges: time kinds fire once their threshold passes", () => {
  const wt = (
    over: Parameters<typeof worktree>[0],
  ) => [repo({ worktrees: [worktree({ path: W, ...over })] })];
  const later = { ...CTX, now: CTX.now + 20 * 60_000 };
  const mid = wt({ state: "rebase", lastActivity: CTX.now });
  assertEquals(edges(facts(mid, CTX), facts(mid, later)).map((d) => d.kind), [
    "half-done",
  ]);
  const old = wt({
    dirty: 2,
    ahead: 1,
    lastActivity: CTX.now - 5 * 86_400_000,
  });
  assertEquals(kinds(wt({ lastActivity: CTX.now - 5 * 86_400_000 }), old), [
    "stale-dirty",
    "unpushed",
  ]);
});

Deno.test("snoozeKey is kind and worktree", () => {
  const [d] = edges(facts([repo()], CTX), facts(prSnap(null), CTX));
  assertEquals(snoozeKey(d), `wt-added:${W}`);
  assertEquals(
    snoozeKey({ kind: "gh-error", wt: null, repo: "/r/forest" }),
    "gh-error:/r/forest",
  );
});

Deno.test("edges: switching to a branch with a merged PR is silent", () => {
  const at = (branch: string, p: Pr | null, over = {}) => [
    repo({
      prListed: true,
      worktrees: [
        worktree({ path: W, branch, lastActivity: CTX.now, pr: p, ...over }),
      ],
    }),
  ];
  const busy = { ports: [3000], behind: 2, behindMain: 3 };
  assertEquals(
    kinds(
      at("feat", pr()),
      at("old", pr({ number: 9, state: "MERGED" }), busy),
    ),
    ["branch-switched"],
  );
  assertEquals(kinds(at("feat", pr()), at("old", null, busy)), [
    "branch-switched",
  ]);
});

Deno.test("edges: diverged after local rebase does not fire pushed-to-branch", () => {
  const wt = (ahead: number, behind: number) => [
    repo({
      worktrees: [
        worktree({ path: W, ahead, behind, lastActivity: CTX.now }),
      ],
    }),
  ];
  assertEquals(kinds(wt(1, 0), wt(1, 2)), []);
  assertEquals(kinds(wt(0, 0), wt(0, 2)), ["pushed-to-branch"]);
});

Deno.test("edges: a new reply in an existing thread fires new-comment", () => {
  const base = prCard(JSON.parse(GH_CARD));
  const card = (replies: number, lastBy: string) => ({
    ...base,
    comments: [],
    threads: [{
      path: "a.ts",
      line: 1,
      login: "octo",
      body: "hi",
      tag: "",
      url: "t1",
      at: 1,
      replies,
      lastBy,
      resolved: false,
    }],
  });
  const at = (replies: number, lastBy = "octo") =>
    prSnap(pr({ card: card(replies, lastBy) }));
  assertEquals(kinds(at(0), at(1)), ["new-comment"]);
  assertEquals(kinds(at(1), at(2, base.author)), []);
});

import { sshHostName, ticketFor } from "./parse.ts";

Deno.test("ticketFor: branch key, any case, through the template", () => {
  assertEquals(
    ticketFor("https://t/{key}", null, "jake/rom-1234-slug"),
    { key: "ROM-1234", url: "https://t/ROM-1234" },
  );
});

Deno.test("ticketFor: falls through branch, PR title, subject in order", () => {
  assertEquals(
    ticketFor("https://t/{key}", null, "feat/x", "ABC-9: thing", "DEF-1 fix"),
    { key: "ABC-9", url: "https://t/ABC-9" },
  );
  assertEquals(ticketFor("https://t/{key}", null, "feat/x", null, "fix"), null);
});

Deno.test("ticketFor: #n links to repo issues, never the template", () => {
  assertEquals(
    ticketFor("https://t/{key}", "https://github.com/a/b", "fix #12 crash"),
    { key: "#12", url: "https://github.com/a/b/issues/12" },
  );
  assertEquals(ticketFor(undefined, null, "fix #12 crash"), null);
  assertEquals(ticketFor(undefined, null, "jake/rom-1234-slug"), null);
  assertEquals(ticketFor("https://t/{key}", null, "see a#12 or x/#3"), null);
});

Deno.test("sshHostName reads the hostname line of ssh -G", () => {
  assertEquals(
    sshHostName("user git\nhostname github.com\nport 22\n"),
    "github.com",
  );
  assertEquals(sshHostName(""), null);
});

Deno.test("prStatus: weight", () => {
  const w = (o: Partial<Pr>) => prStatus(pr(o)).weight;
  assertEquals(w({ state: "MERGED" }), "quiet");
  assertEquals(w({ state: "CLOSED" }), "quiet");
  assertEquals(w({ isDraft: true }), "quiet");
  assertEquals(w({ mergeable: "CONFLICTING" }), "loud");
  assertEquals(w({ reviewDecision: "CHANGES_REQUESTED" }), "loud");
  assertEquals(w({ ci: { state: "fail", failing: [] } }), "loud");
  assertEquals(w({ mergeState: "CLEAN", reviewDecision: "APPROVED" }), "loud");
  assertEquals(w({ reviewDecision: "REVIEW_REQUIRED" }), "loud");
  assertEquals(w({ reviewDecision: "APPROVED" }), "quiet");
  assertEquals(w({ mergeState: "BEHIND" }), "quiet");
});

const rank = (p: Pr | null, behindMain: number | null = 0) => ({
  pr: p,
  dirty: 0,
  behindMain,
});

Deno.test("bucket", () => {
  assertEquals(bucket(rank(null)), "none");
  assertEquals(bucket(rank(pr({ state: "MERGED" }))), "done");
  assertEquals(bucket(rank(pr({ state: "CLOSED" }))), "done");
  assertEquals(bucket(rank(pr({ mergeable: "CONFLICTING" }))), "attention");
  assertEquals(
    bucket(rank(pr({ reviewDecision: "CHANGES_REQUESTED" }))),
    "attention",
  );
  assertEquals(
    bucket(rank(pr({ ci: { state: "fail", failing: [] } }))),
    "attention",
  );
  assertEquals(bucket(rank(pr(), 3)), "attention");
  assertEquals(bucket(rank(null, 3)), "none");
  assertEquals(bucket(rank(pr({ state: "MERGED" }), 3)), "done");
  assertEquals(bucket(rank(pr(), null)), "inflight");
  assertEquals(bucket(rank(pr({ isDraft: true }))), "inflight");
  assertEquals(
    bucket(rank(pr({ reviewDecision: "REVIEW_REQUIRED" }))),
    "inflight",
  );
});

Deno.test("orderWts: bucket then activity, stable", () => {
  const a = (id: string, lastActivity: number, p: Pr | null) => ({
    id,
    lastActivity,
    ...rank(p),
  });
  const input = [
    a("none-new", 9, null),
    a("done", 8, pr({ state: "MERGED" })),
    a("flight-old", 1, pr()),
    a("hot-old", 2, pr({ mergeable: "CONFLICTING" })),
    a("flight-new", 5, pr()),
    a("hot-new", 6, pr({ mergeable: "CONFLICTING" })),
    a("tie-1", 3, null),
    a("tie-2", 3, null),
  ];
  const copy = [...input];
  assertEquals(orderWts(input).map((w) => w.id), [
    "hot-new",
    "hot-old",
    "flight-new",
    "flight-old",
    "done",
    "none-new",
    "tie-1",
    "tie-2",
  ]);
  assertEquals(input, copy);
});

Deno.test("bucketSummary", () => {
  const fail = rank(pr({ ci: { state: "fail", failing: [] } }));
  const review = rank(pr({ reviewDecision: "REVIEW_REQUIRED" }));
  assertEquals(bucketSummary([]), "");
  assertEquals(bucketSummary([rank(null), rank(pr({ isDraft: true }))]), "");
  assertEquals(
    bucketSummary([review, fail, review]),
    "1 failing · 2 in review",
  );
  assertEquals(
    bucketSummary([
      rank(pr({ mergeState: "CLEAN", reviewDecision: "APPROVED" })),
      rank(pr({ reviewDecision: "CHANGES_REQUESTED" })),
      rank(pr({ mergeable: "CONFLICTING" })),
      review,
      fail,
      rank(pr({ state: "MERGED" })),
    ]),
    "1 failing · 1 conflicts · 1 changes requested · 1 in review · 1 ready",
  );
});

Deno.test("isTrustedWrite allows local Host with no or local Origin", () => {
  assertEquals(isTrustedWrite("localhost:38471", null), true);
  assertEquals(isTrustedWrite("forest-server.localhost:38471", null), true);
  assertEquals(
    isTrustedWrite("localhost:38472", "http://forest-app.localhost:38472"),
    true,
  );
  assertEquals(
    isTrustedWrite("localhost:51234", "http://localhost:51234"),
    true,
  );
  assertEquals(
    isTrustedWrite("127.0.0.1:38471", "http://localhost:38471"),
    true,
  );
  assertEquals(
    isTrustedWrite("localhost:38471", "https://evil.example"),
    false,
  );
  assertEquals(
    isTrustedWrite("localhost:38471", "http://localhost:3000"),
    false,
  );
  assertEquals(isTrustedWrite("localhost:38471", "null"), false);
  assertEquals(isTrustedWrite("evil.example:38471", null), false);
  assertEquals(isTrustedWrite(null, null), false);
});

import { ticketInfo } from "./parse.ts";

Deno.test("ticketInfo: keeps known string fields, maps status to a category", () => {
  assertEquals(
    ticketInfo(
      '{"title":"Fix it","status":"in_progress","assignee":"Jake","x":1}',
    ),
    {
      title: "Fix it",
      status: "in progress",
      category: "doing",
      assignee: "Jake",
      actions: [],
    },
  );
  assertEquals(
    ticketInfo('{"title":"t","status":"In QA","category":"indeterminate"}')
      ?.category,
    "doing",
  );
  assertEquals(ticketInfo('{"title":{"a":1},"status":"Weird"}'), {
    title: "",
    status: "Weird",
    category: null,
    assignee: null,
    actions: [],
  });
  assertEquals(ticketInfo("not json"), null);
  assertEquals(ticketInfo("null"), null);
});

Deno.test("ticketInfo: actions drop the current status and anything unsafe for $2", () => {
  assertEquals(
    ticketInfo(JSON.stringify({
      status: "in_review",
      actions: [
        "in_review",
        "done",
        "cancelled",
        "done",
        "a;rm -rf",
        3,
        "",
        "x".repeat(41),
      ],
    }))?.actions,
    ["done", "cancelled"],
  );
});

import { doneAction } from "./parse.ts";

Deno.test("doneAction: first action whose word means done", () => {
  const info = ticketInfo(JSON.stringify({
    status: "todo",
    actions: ["In Progress", "cancelled", "Done", "closed"],
  }))!;
  assertEquals(doneAction(info), "Done");
  assertEquals(doneAction({ ...info, actions: ["cancelled"] }), null);
});

Deno.test("fmtSize steps decimal units and fmtCount groups digits", () => {
  assertEquals(
    [0, 1, 999, 43_118, 14_200_000, 3e12].map(fmtSize),
    ["0 bytes", "1 byte", "999 bytes", "43.1 kB", "14.2 MB", "3,000 GB"],
  );
  assertEquals(fmtCount(1340), "1,340");
});

Deno.test("agoText buckets elapsed time and clamps the future", () => {
  const now = 10 * 86400_000;
  assertEquals(agoText(now, 0), "—");
  assertEquals(agoText(now, null), "—");
  assertEquals(agoText(now, now + 5000), "now");
  assertEquals(agoText(now, now - 59_999), "now");
  assertEquals(agoText(now, now - 60_000), "1m");
  assertEquals(agoText(now, now - 3_599_000), "59m");
  assertEquals(agoText(now, now - 3_600_000), "1h");
  assertEquals(agoText(now, now - 86_400_000), "1d");
});

Deno.test("dur pads minutes and seconds", () => {
  assertEquals(dur(null), "–");
  assertEquals(dur(-1), "–");
  assertEquals(dur(0), "0s");
  assertEquals(dur(59_400), "59s");
  assertEquals(dur(59_600), "1m 00s");
  assertEquals(dur(65_000), "1m 05s");
  assertEquals(dur(3_605_000), "1h 00m");
});

Deno.test("clip keeps short text and ellipsizes to n", () => {
  assertEquals(clip(), "");
  assertEquals(clip("abc", 3), "abc");
  assertEquals(clip("abcd", 3), "ab…");
  assertEquals(clip("x".repeat(60)).length, 48);
});

Deno.test("shortId takes a uuid v7 tail and anything else's head", () => {
  assertEquals(shortId("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"), "2e3f4a5b");
  assertEquals(shortId("3f2a1b0c-9d8e-4f7a-b6c5-d4e3f2a1b0c9"), "3f2a1b0c");
});

Deno.test("splitPath keeps the trailing slash on the dir", () => {
  assertEquals(splitPath("a.ts"), ["", "a.ts"]);
  assertEquals(splitPath("src/a.ts"), ["src/", "a.ts"]);
  assertEquals(splitPath("src/lib/"), ["src/lib/", ""]);
});

Deno.test("relWt is relative only under the repo root", () => {
  const r = { path: "/c/forest" };
  assertEquals(relWt(r, { path: "/c/forest" }), ".");
  assertEquals(relWt(r, { path: "/c/forest/.worktrees/x" }), ".worktrees/x");
  assertEquals(relWt(r, { path: "/c/forest-old" }), "/c/forest-old");
});

Deno.test("prAb counts against the PR base while it is open", () => {
  const w = { ahead: 1, behind: 0, aheadMain: 3, behindMain: 4 };
  assertEquals(prAb(w), { ahead: 1, behind: 0 });
  assertEquals(prAb({ ...w, pr: { state: "MERGED" } }), {
    ahead: 1,
    behind: 0,
  });
  assertEquals(prAb({ ...w, pr: { state: "OPEN" } }), { ahead: 3, behind: 4 });
  assertEquals(
    prAb({ ...w, pr: { state: "OPEN", card: { ahead: 2, behind: 0 } } }),
    { ahead: 2, behind: 0 },
  );
});

Deno.test("renamed is the remote only when it differs", () => {
  assertEquals(renamed({ remote: null, branch: "a" }), null);
  assertEquals(renamed({ remote: "a", branch: "a" }), null);
  assertEquals(renamed({ remote: "b", branch: "a" }), "b");
});

Deno.test("branchUrl encodes each segment and needs both urls", () => {
  const r = { webUrl: "https://github.com/o/r" };
  assertEquals(
    branchUrl(r, { remote: "feat/a#1" }),
    "https://github.com/o/r/tree/feat/a%231",
  );
  assertEquals(branchUrl(r, { remote: null }), null);
  assertEquals(branchUrl({ webUrl: null }, { remote: "a" }), null);
  assertEquals(branchUrl(undefined, { remote: "a" }), null);
});

Deno.test("dirName shows a folder only when it differs from the branch", () => {
  const w = { path: "/r/.worktrees/x", branch: "feat/x", isPrimary: false };
  assertEquals(dirName(w), null);
  assertEquals(dirName({ ...w, branch: "feat/y" }), "x");
  assertEquals(dirName({ ...w, branch: "y", isPrimary: true }), null);
});

Deno.test("prOffSummary names where gh failed", () => {
  const ok = { name: "ok", webUrl: "u", prError: null };
  const bad = (name: string, prError = "signed out") => ({
    name,
    webUrl: "u",
    prError,
  });
  assertEquals(prOffSummary([ok]), null);
  assertEquals(prOffSummary([bad("a"), bad("b", "no access")]), {
    text: "PR badges off: signed out; no access",
    detail: "a: signed out\nb: no access",
  });
  assertEquals(
    prOffSummary([ok, bad("a"), bad("b")])?.text,
    "PR badges off in a, b: signed out",
  );
  assertEquals(
    prOffSummary([ok, bad("a"), bad("b"), bad("c"), bad("d")])?.text,
    "PR badges off in 4 repos: signed out",
  );
});

Deno.test("commonPrefix", () => {
  assertEquals(commonPrefix([]), "");
  assertEquals(commonPrefix(["src/a"]), "src/a");
  assertEquals(commonPrefix(["src/app", "src/api", "src/a"]), "src/a");
  assertEquals(commonPrefix(["a", "b"]), "");
});

Deno.test("colTemplate and colsMin stretch the lead or a trailing track", () => {
  const branch = { key: "branch", width: "8rem" };
  const age = { key: "age", width: "2rem" };
  const gutter = "calc(0.75rem + (2 - var(--depth, 0)) * var(--indent))";
  assertEquals(
    colTemplate([branch, age], branch, {}),
    `${gutter} minmax(0, 1fr) 2rem`,
  );
  assertEquals(
    colTemplate([branch, age], branch, { branch: "10rem" }),
    `${gutter} 10rem 2rem minmax(0, 1fr)`,
  );
  assertEquals(
    colTemplate([age], undefined, {}),
    `${gutter} 2rem minmax(0, 1fr)`,
  );
  assertEquals(
    colsMin([branch, age], branch, {}),
    "calc(3.75rem + 1.5rem + 12rem + 2rem)",
  );
  assertEquals(
    colsMin([branch, age], branch, { branch: "10rem" }),
    "calc(3.75rem + 1.5rem + 10rem + 2rem)",
  );
});

Deno.test("changedWts reports only the rows that moved since the last snapshot", () => {
  const row = (path: string, o = {}) => ({
    path,
    head: "a",
    dirty: 1,
    staged: 0,
    modified: 1,
    ahead: 0,
    aheadMain: 0,
    lastActivity: 1,
    ...o,
  });
  const first = [row("/a"), row("/b")];
  assertEquals(changedWts([], first), new Set());
  const second = [row("/a", { staged: 1 }), row("/b")];
  assertEquals(changedWts(first, second), new Set(["/a"]));
  // /a changed before, but not in this snapshot
  const third = [second[0], row("/b", { head: "b" }), row("/c")];
  assertEquals(changedWts(second, third), new Set(["/b", "/c"]));
  // staging the rest of a partly staged file moves only `modified`
  assertEquals(
    changedWts(first, [row("/a", { modified: 0 }), row("/b")]),
    new Set(["/a"]),
  );
});
