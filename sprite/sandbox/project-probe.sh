#!/usr/bin/env bash
# Ticket 09 step 2: identical Project customisations in a checkout, kept out of
# git through .git/info/exclude. Run on the machine that owns the files.
#   project-probe.sh <checkout>
set -euo pipefail
dir=${1:?checkout}
cd "$dir"
grep -qxF 'AGENTS.md' .git/info/exclude || printf 'AGENTS.md\n.opencode/\n' >> .git/info/exclude
cat > AGENTS.md <<'MD'
# Probe
PROBE-AGENTS-MD: when asked for the probe word, answer "marmalade".
MD
mkdir -p .opencode/agents .opencode/plugins
cat > .opencode/agents/probe.md <<'MD'
---
description: Probe agent from the Project's .opencode folder (ticket 09)
---
You are the probe agent.
MD
cat > .opencode/plugins/project-probe.ts <<'TS'
// Logs once per Location so the Brain's service log shows the Project plugin loaded.
export default {
  id: "project-probe",
  setup(ctx: any) {
    console.log(`[project-probe] loaded ${ctx.location?.directory}`)
  },
}
TS
git status --short | wc -l
