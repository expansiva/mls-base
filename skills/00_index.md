# Skill: Index — which skill to read before touching what

Map of the shared knowledge base in `mls-base/skills/`. Read the entry for the area you are about
to change **before** you open the code. Everything here is developer-facing documentation.

## ⚠ Two different things are called `skills/` in this repo

| path | what it is | changing it changes |
|---|---|---|
| `mls-base/skills/*.md` | **developer documentation** (this folder) | nothing at runtime |
| `mls-102035/l2/agentNewSolution/skills/*.md`, `mls-102020/l2/agentMaterializeL2/.../skills`, any `<agent>/skills/` | **text injected into generation prompts** | the apps the agents generate |

Editing an agent's `skills/` file is a **product change**, not documentation. It ships in the next
generated app. Never edit one to "improve the docs".

## The generation chain

| agent | project | writes | skill |
|---|---|---|---|
| `agentNewSolution5` (NS5) | `mls-102035` | `l4` sources only (no derived copies); never dispatches CB/CF | [`agentNewSolution5.md`](agentNewSolution5.md) |
| `agentPlannerL4` | `mls-102035` | lists l4 artifacts and writes `pool/l1`+`pool/l2`; dispatch to other planners is suspended (p4_06); no LLM | [`agentPlannerL4.md`](agentPlannerL4.md) |
| `agentChangeBackend` (CB) | `mls-102021` | `l1` (backend) | [`agentChangeBackend.md`](agentChangeBackend.md) |
| `agentMaterializeL2` (CF) | `mls-102020` | `l2` (frontend) | [`agentMaterializeL2.md`](agentMaterializeL2.md) |
| `agentPlannerL2` (P2) | `mls-102020` | `l4/<mod>/pool/l2/<device>/menu.json` menu v2.2 (tree of hubs/pages/organisms including inbox/alerts, authorities by actor, `meta.journeys` + `meta.processes` + `meta.removed`, `action` per node) from a complete l4 and `pool/l2` (does not delete the pool or write `pool/l1` during the marco; device today is `web`) | this index; code in `mls-102020/l2/agentPlannerL2` (`entry10` + `menu20`; `workspaces20`/`contracts30`/`shared40`/`requests50` parked as of 18/09/2026) |
| `agentPlannerL1` (P1) | `mls-102021` | `l1/<mod>/pipeline/pipeline.json` from a complete l4, `pool/l1` (`needs.json` from l2) and the existing l1 inventory; `plan20` writes `pool/l2/web/backend.json` (does not delete the pool or write l1 `.defs.ts`/`.ts`) | this index; code in `mls-102021/l2/agentPlannerL1` (`entry10` + `plan20`) |
| `agentDefsL1` (D1) | `mls-102021` | L1 defs under `l1/<mod>/` plus `l1/<mod>/pipeline/agentDefsL1/` (`input.json`, drafts, `report.json`). Does not materialize `.ts`, does not write the planner pipeline, effort, backend or l5 | [`agentDefsL1.md`](agentDefsL1.md) |
| `agentDefsL2` (D2) | `mls-102020` | typed contracts plus shared and paired desktop/mobile frontend defs; no materialization | [`agentDefsL2.md`](agentDefsL2.md) |
| runtime / publish | `mls-102033`, `mls-102034`, `mls-base/scripts` | the running app | [`runtimeEnvironment.md`](runtimeEnvironment.md) + [`publishGitBackend.md`](publishGitBackend.md) |

Cross-cutting:

- [`certificacao.md`](certificacao.md) — how to prove a change to an agent is safe (the two
  tsconfigs, the test baseline). **Read before claiming any agent change is done.**
- [`checklistPosRun.md`](checklistPosRun.md) — after a run: did the generated `.ts` match what the
  `.defs.ts` asked? Commands per agent.
- [`executora.md`](executora.md) — how work is specified and handed to the executing session.
- [`agentsBestPractices.md`](agentsBestPractices.md) — designing a new agent.
- [`agentCodeIsPrivate.md`](agentCodeIsPrivate.md) — **no agent imports another agent's folder**; shared code is promoted to `l2/helpers/` (Wagner, 30/09/2026). Baseline of existing debt per owner.
- [`agentTest.md`](agentTest.md) — every agent step gets a `.test.ts`.
- [`monitorTests.md`](monitorTests.md) — how the GENERATED app's own cases run (two global phases,
  one immutable id pool, `<seedRef>`, what `inconclusive`/`knownFail` mean). **Read before designing
  or changing a generated test case** — the case format is a single BFF call, not a script.
- [`collab_messages.md`](collab_messages.md) — the task/step engine the agents run on.
- [`modelTypes.md`](modelTypes.md) — model preference per prompt. The alias `decision` is not one of those markers; see [`model_decision.md`](model_decision.md).
- [`configuration.md`](../mls-102020/l2/aura/molecules/skills/configuration.md) (lives next to the groups, in `mls-102020`) — a molecule group's `configuration.ts`: the design-time
  properties (Properties tab) and the `slotOrder` (which slots reorder, which move in pairs). **Read
  before creating a group, adding a molecule to one, or renaming a slot or property.**
- [`studioTour.md`](studioTour.md) — adding a guided tour ("primeiros passos") to a Studio panel: the common engine in `mls-102027/l2/tour`, the tours and their words in the owner project's `tour/` folder, the `data-tour` marks, the "?" component, the offer, chaining a knob into the editor it opens, the test, and the traps already paid for.
- [`mlsProjectsArch.md`](mlsProjectsArch.md) — project layout in production; three implementations of the mls lib surface (cfe / host CLI / runtime VM).
- [`browserLocal.md`](browserLocal.md) — browsing/clicking a screen from Codex or Claude Code on the Mac: `pnpm run browser -- -s=<client>-<id> …` (Playwright CLI + Chromium; never branded Google Chrome or a human profile); setup once, named session, read only the region you need.
- [`publishLima.md`](publishLima.md) — publishing an app to lima: changed dependencies go along as working-tree snapshots, what the local lock protects and what to check first (dirty app/deps, `.collab-msg.lock`).
- [`crossPlatform.md`](crossPlatform.md) — **the dev-machine scripts (`publishGit`, `vmInit`, `tools/lima`, `tools/browser`) must run on Mac (lima) and Windows (multipass)**; scope and how to run the tests on both. Read before changing any of them.
- [`limaLocal.md`](limaLocal.md) — preparing and reserving the lima bench for a test campaign: `pnpm run lima:preparar -- 102047 --session <c> --db migrate|reset`, one `lima.lock` per campaign, and how publish, seed and `tools/browser` respect it.

## Rules that hold everywhere

1. **Generated apps are evidence, not workspaces.** `mls-base/mls-1020xx` client projects are
   written by the agents. Never hand-edit one to fix a defect: fix the generator and regenerate.
   A hand-fixed app hides the bug and the next run brings it back.
2. **What the code can say, the code says.** These files carry what the code cannot: cross-project
   contracts, failure history, and recipes. If a rule can be a test, write the test instead.
3. **A stale line here is worse than no line.** Every claim carries a `file:line` or a date. If you
   cannot re-verify it, do not write it.
4. **Strong types, always.** Anything that travels — queue args, step payloads, seed rows — needs a
   declared interface and a typed builder. A bare `JSON.stringify({ … })` or
   `Record<string, unknown>` gives the compiler nothing to check, and the defect surfaces in a user's
   run instead of at build time (31/08/2026: two runs lost because one producer of the page args
   omitted a newly required field). Prefer a compile error to a test, and a test to a runtime guard.
5. **The same agent runs in the browser AND on the host.** (01/09/2026.) The Studio browser stays
   valid; the `collab-msg` CLI (Deno) is an additional host, never a replacement. So: branch on
   **capability**, never on host — `typeof mls.editor?.getModel === 'function'`, never
   `"Deno" in globalThis` to change agent logic. Where the capability exists, browser behaviour is
   byte-identical to before. A missing capability is a **state, not an error**: a field like
   `tscGate: 'unavailable'` is not a degradation, a finding, or a worse verdict. Verdicts record
   the host, and family counts only compare **within the same host**. Every new path needs a test
   on **both** sides. The graph guards (`nsCreateAgentGraph`, `cfeCreateAgentGraph`,
   `cbCreateAgentGraph`, `libStor`) prove no static Monaco/DOM import creeps back into the
   `createAgent()` graph — see the am1–am8 wave.
6. **No `todo/` paths in committed code.** `todo/` is disposable and gitignored; code keeps the
   motivation, never the pointer. Guard: `mls-102020/l2/aura/molecules/shared/localDocRefs.test.ts`.
7. **The l4 is the only source of business meaning. CB and CF transcribe; they do not infer.**
   An inference by name (suffix `Id`, substring, vocabulary) in the CB or the CF is a defect with
   two possible owners: the l4 did not declare it, or it declared it and the consumer did not read
   it. Never fixed by improving the heuristic. Guard: `cbInferenceRatchet.test.ts` /
   `cfeInferenceRatchet.test.ts` (n05, 2026-09-08).

*Written 31/08/2026; rule 5 (multi-host) added 01/09/2026; rule 7 (l4 is meaning) added 08/09/2026.*

## MDM (engine)

- `mls-102034/l1/mdm/README.md` — documentação funcional do MDM (registro em 4 camadas, visibilidade, papéis, relacionamentos, `mdm_tag` e login, prospects, custo das buscas, invariantes, mapa de arquivos). Skill injetada nos agentes: `mls-102035/l2/agentNewSolution5/skills/mdm.md`.

## Reading data on the remote VM (app 102047)

- [`consultasPreAprovadasVm.md`](consultasPreAprovadasVm.md) — how any planner asks the runtime for one of the 8 read-only queries the Wagner pre-approved on 29/11/2026 (cm log, user, room, version, project, release, processes, session organization). Catalog and limits: `todo/runtime/docs/consultas_pre_aprovadas_102047.md`.
- [`tokenLLM.md`](tokenLLM.md) — where the LLM key (tokenLLM, the org cak_ key) lives on the VM, a new VM, the Mac and the lima, and how to check it present/absent without ever printing it (Wagner decisions 103/104, 29/11/2026).
