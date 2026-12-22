# Skill: Index — which skill to read before touching what

Map of the shared knowledge base in `mls-base/skills/`. Read the entry for the area you are about
to change **before** you open the code. Everything here is developer-facing documentation.

## ⚠ Three different things with almost the same name

| path | what it is | changing it changes |
|---|---|---|
| `mls-base/skills/*.md` | **common developer documentation** (this folder) | nothing at runtime |
| `<agent>/skill/README.md` (singular) | **the documentation of one agent**: what it reads and writes, its concepts, its steps, what it does not do. No code loads it | nothing at runtime |
| `<agent>/skills/*.md` (plural), such as `mls-102035/l2/agentNewSolution5/skills/` and `mls-102020/l2/agentDefsL2/skills/` | **text injected into generation prompts** | the apps the agents generate |

Editing an agent's `skills/` file is a **product change**, not documentation. It ships in the next
generated app. Never edit one to "improve the docs".

There is one text per agent, in its `skill/README.md`. The commit that changes an agent changes that file
too, or says why not. Do not write a second one here.

## The generation chain

| agent | project | writes | skill |
|---|---|---|---|
| `agentNewSolution5` (NS5) | `mls-102035` | the L4 sources of a new module; never dispatches the L2 or L1 agents | [skill](../mls-102035/l2/agentNewSolution5/skill/README.md) |
| `agentNewReleasePrompt` | `mls-102035` | the edited version of a finished module's L4 (`tobe/plan`) and its sealed revision, from a request in plain text | [skill](../mls-102035/l2/agentNewReleasePrompt/skill/README.md) |
| `agentReviewSolution` | `mls-102035` | the reviewed output revision of a sealed L4 change | [skill](../mls-102035/l2/agentReviewSolution/skill/README.md) |
| `agentImproveSolution` | `mls-102035` | suggestions for the module in `improve.defs.ts`; does not change the L4 | [skill](../mls-102035/l2/agentImproveSolution/skill/README.md) |
| `agentPlannerL4` | `mls-102035` | the planning pool: `l4diff.json`, `changeEffort.json` and the messages to the planners; applies and closes a release | [skill](../mls-102035/l2/agentPlannerL4/skill/README.md) |
| `agentPlannerL2` | `mls-102020` | the plan of the screens (`menu.json`), what each page needs from the backend (`needs.json`) and the effort | [skill](../mls-102020/l2/agentPlannerL2/skill/README.md) |
| `agentDefsL2` | `mls-102020` | the frontend defs: page drafts, shared and the page contracts with the backend | [skill](../mls-102020/l2/agentDefsL2/skill/README.md) |
| `agentMaterializeL2` | `mls-102020` | the `.ts` of the screens, the help text and the frontend part of `l5/config.json` | [skill](../mls-102020/l2/agentMaterializeL2/skill/README.md) |
| `agentNewReleaseL2` | `mls-102020` | runs the frontend part of a release from its change effort; no model | [skill](../mls-102020/l2/agentNewReleaseL2/skill/README.md) |
| `agentDefsL1` | `mls-102021` | the backend defs, in six stages (`/rebuild`, `/stage`) | [skill](../mls-102021/l2/agentDefsL1/skill/README.md) |
| `agentMaterializeL1` | `mls-102021` | the `.ts` of the backend and the backend part of `l5/project.json` | [skill](../mls-102021/l2/agentMaterializeL1/skill/README.md) |
| `agentPlannerL1` | `mls-102021` | **previous path**: the backend plan (`backend.json`), still read by the L2 effort | [skill](../mls-102021/l2/agentPlannerL1/skill/README.md) |
| `agentNewReleaseL1` | `mls-102021` | **previous path**: today a release goes through `agentDefsL1` `/stage <m> newRelease` | [skill](../mls-102021/l2/agentNewReleaseL1/skill/README.md) |
| `agentAssistant` | `mls-102020` | nothing on disk; not a generator: it runs commands of the generated app from a sentence of the user | [skill](../mls-102020/l2/agentAssistant/skill/README.md) |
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
7. **The l4 is the only source of business meaning. The L1 and L2 agents transcribe; they do not infer.**
   An inference by name (suffix `Id`, substring, vocabulary) in one of them is a defect with
   two possible owners: the l4 did not declare it, or it declared it and the consumer did not read
   it. Never fixed by improving the heuristic. Guard: `cbInferenceRatchet.test.ts` /
   `cfeInferenceRatchet.test.ts` (n05, 2026-09-08).

*Written 31/08/2026; rule 5 (multi-host) added 01/09/2026; rule 7 (l4 is meaning) added 08/09/2026;
one skill per agent, in the agent's own folder, 21/12/2026 (Wagner).*

## MDM (engine)

- `mls-102034/l1/mdm/README.md` — documentação funcional do MDM (registro em 4 camadas, visibilidade, papéis, relacionamentos, `mdm_tag` e login, prospects, custo das buscas, invariantes, mapa de arquivos). Skill injetada nos agentes: `mls-102035/l2/agentNewSolution5/skills/mdm.md`.

## Reading data on the remote VM (app 102047)

- [`consultasPreAprovadasVm.md`](consultasPreAprovadasVm.md) — how any planner asks the runtime for one of the 8 read-only queries the Wagner pre-approved on 29/11/2026 (cm log, user, room, version, project, release, processes, session organization). Catalog and limits: `todo/runtime/docs/consultas_pre_aprovadas_102047.md`.
- [`tokenLLM.md`](tokenLLM.md) — where the LLM key (tokenLLM, the org cak_ key) lives on the VM, a new VM, the Mac and the lima, and how to check it present/absent without ever printing it (Wagner decisions 103/104, 29/11/2026).
