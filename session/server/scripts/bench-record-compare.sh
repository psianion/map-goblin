#!/usr/bin/env bash
# What a change costs a player's token move, against another commit, measured side by side.
# Run from anywhere, on a machine doing nothing else (no tests, no build, no dev server):
#
#   bash session/server/scripts/bench-record-compare.sh [base-ref=main] [rounds=6] [state=none] [wire=whole]
#
# state: none (no fight), fight (the mover's turn in a running fight) or limit (the same with the
# speed limit on; a base from before the speed limit runs its plain fight).
#
# wire: whole (every update whole, as the bot takes them) or patches (as a table tab does).
#
# It copies the base commit's server and rules source and the working tree's into a scratch folder, runs
# bench-record.ts's speed mode on each in turn (warm and cold, `rounds` times each), and prints the
# median of the runs' medians and of their p95s. Runs taken minutes apart drift by more than the
# change being measured; taking them in turn is what makes the comparison mean something.
#
# Budget: the working tree within 10% of the base, and never more than 0.15 ms slower.
set -euo pipefail
cd "$(dirname "$0")/.."
base="${1:-main}"
rounds="${2:-6}"
state="${3:-none}"
wire="${4:-whole}"
tmp=".bench-record"
trap 'rm -rf "$tmp"' EXIT
rm -rf "$tmp"
# Each side's own @dnd/mechanics sits beside its server source, found before the workspace's.
mkdir -p "$tmp"/{base,head}/node_modules/@dnd/mechanics
git -C ../.. archive "$base" session/server/src | tar -x -C "$tmp/base" --strip-components=2
cp -r src "$tmp/head/src"
git -C ../.. archive "$base" packages/mechanics/package.json packages/mechanics/src | tar -x -C "$tmp/base/node_modules/@dnd" --strip-components=1
cp -r ../../packages/mechanics/{package.json,src} "$tmp/head/node_modules/@dnd/mechanics/"
for v in base head; do
  sed "s#'\.\./src/#'./src/#g" scripts/bench-record.ts > "$tmp/$v/bench.ts"
done

for temp in warm cold; do
  for _ in $(seq "$rounds"); do
    for v in base head; do
      echo "$temp $v $(pnpm exec tsx "$tmp/$v/bench.ts" speed "$temp" "$state" "$wire" 2>/dev/null | grep '^{')"
    done
  done
done > "$tmp/results.txt"

node -e '
const lines = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n")
const runs = {}
for (const line of lines) {
  const [temp, v, ...json] = line.split(" ")
  const run = JSON.parse(json.join(" "))
  if (run.errors) throw new Error(`${temp} ${v}: ${run.errors} refused commands`)
  ;((runs[temp] ??= {})[v] ??= []).push(run)
}
const mid = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
let ok = true
let busy = false
for (const [temp, by] of Object.entries(runs)) {
  for (const key of ["median", "p95"]) {
    const base = mid(by.base.map((r) => r[key]))
    const head = mid(by.head.map((r) => r[key]))
    const within = head <= base * 1.1 && head - base <= 0.15
    ok &&= within
    const pct = (((head - base) / base) * 100).toFixed(1)
    console.log(`${temp} ${key}: base ${base.toFixed(3)} ms, head ${head.toFixed(3)} ms, ${head >= base ? "+" : ""}${pct}%  ${within ? "inside" : "OUTSIDE"} the budget`)
  }
  // One slow run is a hiccup the medians absorb; a third of them off by 15% is a busy machine.
  const medians = by.base.map((r) => r.median)
  const centre = mid(medians)
  if (medians.filter((m) => Math.abs(m - centre) > centre * 0.15).length > medians.length / 3) busy = true
  console.log(`  base medians: ${medians.map((m) => m.toFixed(3)).join(" ")}`)
  console.log(`  head medians: ${by.head.map((r) => r.median.toFixed(3)).join(" ")}`)
}
if (busy) console.log("BUSY: more than a third of the base runs are 15% off their own median. Something else was running; this measurement does not count.")
console.log(busy ? "RESULT: invalid" : ok ? "RESULT: inside the budget" : "RESULT: outside the budget")
' "$tmp/results.txt"
