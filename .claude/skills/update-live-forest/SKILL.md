---
name: update-live-forest
description: Use after a forest PR merges (the end of full-send or babysit-prs in this repo), or when Jake asks whether the running forest is up to date. Fast-forwards the main checkout, rebuilds the UI, and tells Jake if he needs to restart forest.
---

# Update the live forest

The running forest serves `~/Code/forest` (the main checkout). Nothing updates
it on its own, so a merged PR isn't live until this runs. This is the one time
you change that checkout.

## 1. How far behind

```bash
cd ~/Code/forest
git fetch -q origin
git status -sb | head -5
git log --oneline HEAD..origin/main
```

Not on `main`, uncommitted changes, or commits ahead of `origin/main`: change
nothing and tell Jake what you found. Nothing behind: skip to step 3, running
the step 2 build line first if `dist/index.html` is older than the HEAD commit.

## 2. Update

```bash
set -e
cd ~/Code/forest
git merge --ff-only origin/main
npm install --no-save --silent && npx vite build --logLevel error
git status --porcelain   # expect nothing
```

`dist/` is gitignored, so without the build the UI stays old. If any command
fails, stop and show Jake the error.

## 3. Does Jake need to restart?

```bash
pid=$(lsof -t -nP -iTCP:38471 -sTCP:LISTEN)
[ -n "$pid" ] && ps -o command= -p $pid
curl -s -o /dev/null --max-time 5 'http://forest-server.localhost:38471/api/t/wts?recent=1' && echo up
```

| Found | Tell Jake |
|---|---|
| Nothing listening | Forest is off; the next `forest` runs the new version |
| `--watch` and up | It reloaded itself; refresh the browser tab |
| No `--watch`, or not up | **Restart forest: Ctrl-C in its Terminal window, then run `forest`** |

Never kill, restart or start it yourself.

## 4. Report

One line: the commit now checked out (`git log --oneline -1`), then the row from
the table.
