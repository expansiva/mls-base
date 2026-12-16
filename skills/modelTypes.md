# Context

Each prompt to use in collab-messages must have a modelType preference, example:

const prompt = `<!-- modelType: code -->
 ...`;

This marker is mandatory for every independently loaded prompt file, including judge, repair,
fan-out and post-processing prompts added after the initial agent implementation. Do not rely on the
provider fallback: an omitted marker may be routed to a deployment-specific alias such as `cost`,
which can be absent or inactive and fail before the LLM produces a payload. Add a mechanical test that
enumerates all prompt files owned by the agent and asserts an explicit active `modelType` marker.

# Model Types

Use this guide to select the best `ModelType` for each task.

```ts
type ModelType =
  | "classifier"
  | "general"
  | "reasoning"
  | "code"
  | "design"
  | "image"
  | "translate"
  | "audio";
```

## Selection

| ModelType | Use when the main task is |
|---|---|
| `classifier` | Classifying, routing, tagging, detecting intent, extracting simple structured data, or validating a result |
| `general` | Answering questions, summarizing, rewriting, documenting, or handling simple instructions |
| `reasoning` | Planning, architecture, analysis, debugging complex problems, comparing alternatives, or making multi-step decisions |
| `code` | Creating, changing, reviewing, testing, or refactoring source code |
| `design` | Designing UI, UX, layouts, pages, components, design systems, Lit 3 interfaces, HTML, CSS, or Tailwind structure |
| `image` | Generating, editing, analyzing, or transforming images |
| `translate` | Translating content between languages while preserving meaning, terminology, and tone |
| `audio` | Transcribing, generating, analyzing, or processing speech and audio |

## Accepted aliases

`agent` is an accepted alias, like `code`. The `agentAssistant` prompts have used `agent` since 27/10/2026.
Wagner, 03/11/2026: "o alias 'code' e 'agent' são dois alias aceito, sem problemas".

## Alias `reasoning_high` (withdrawn, 16/12/2026)

Do not use `reasoning_high` as a `modelType` marker. Use `reasoning` and, for a complex task, add `<!-- reasoningEffort: high -->` (accepted values: max, xhigh, high, medium, low, minimal, none). Wagner, 16/12/2026: "os agentes estão usando o alias 'reasoning_high' , que é um erro , deve usar 'reasoning', e o esforço se for coisas complexas".

History: the lider had accepted it for `agentDefsL1` on 14/12/2026 after the comparison below. Wagner, 16/12/2026, on that comparison: the `HTTP 402` (credit) was resolved and had not happened in the previous 24 hours, so it must not weigh in the estimate.

Historical measurement, 14/12/2026, on the 15 routes of one module:

| Alias | Calls | Model that answered | Time per route call | Output tokens per call | Cost per call (USD) | Wall time |
|---|---|---|---|---|---|---|
| `reasoning_high` | 73 | `gpt-6.2-sol`, as primary, with no fallback | ~33 s | ~2.7k | ~0.06 | ~23 min |
| `reasoning` | 14 | `deepseek-v4-pro` | ~6.5 min | ~39k | ~0.16 | 104 min |

In the `reasoning` run, the other 56 calls fell back to `gpt-6.2-sol` after an `HTTP 402` (credit) from the primary; that was resolved by 16/12/2026. The `reasoning` cost per call above comes only from the 14 calls `deepseek-v4-pro` answered: cheaper per token, but about 14× more output tokens per call.

This table is a measurement, not a guarantee of the registry: the model behind an alias can change. An agent that uses an alias must record the model that answered each call (`provider: … model:` in the step trace). A fallback must never be silent in its report.

## Alias `decision` (a chat `modelType`, with the JSON in the prompt)

`decision` is a registry alias (`models.mode = 'decision'`). An agent uses it through the task prompt: `<!-- modelType: decision -->` in the system message and, in the last user message, only the JSON `{ "state": {…}, "questions": [ … ] }`. The answer comes back as the message text, a JSON `{ "answers": [ … ] }`, and collab-messages records the cost and tokens of the task from `usage` as it does for any chat call. The same alias is also called directly with `POST /v1/decisions`. Both paths run the same code in collab-llm. It does not stream. How to write the prompt, the answer shape, the limits, and what to do with a refusal or a low confidence are in [`model_decision.md`](model_decision.md).

## Optional prompt markers

Besides `modelType`, a system prompt may carry these OPTIONAL `<!-- key: value -->` markers
(parsed by `getCommentsInPrompt` in collab-messages and forwarded to collab-llm):

| Marker | Values | Effect |
|---|---|---|
| `<!-- x-tool-strict: true -->` | `true` | Tool-call arguments are schema-validated server-side (ajv in collab-llm, one alternate-alias retry on violation). Use on every tool-calling step whose output crosses a gate. |
| `<!-- reasoningEffort: high -->` | `none` \| `minimal` \| `low` \| `medium` \| `high` \| `xhigh` \| `max` | Sets `reasoning.effort` for reasoning-capable models (`supports_reasoning` in the model registry); silently ignored otherwise. Omit to use the model default. Prefer `high` only on whole-artifact planning calls (e.g. agentNewSolution e2/e3/e4) — on parallel fan-outs of small items it multiplies latency and cost for little gain. |

Example:

```ts
const prompt = `<!-- modelType: reasoning -->
<!-- x-tool-strict: true -->
<!-- reasoningEffort: high -->
 ...`;
```


## `x-tool-strict` and optional fields (measured 12/09/2026)

Under provider-native strict mode for OpenAI/Azure, collab-llm rewrites the tool schema (`helpers/strictToolSchema.ts`): **every
property becomes required, and every previously-optional property becomes nullable**. The model therefore never sees "optional" — it
sees "`<value> | null`, mandatory". Two consequences for agent schemas:

- A **single-valued optional field** (`{ const: true }`, `{ enum: ['crud'] }`, `{ enum: ['appendOnly'] }`) turns into a coin: the model
  picks the value far more often than `null` (NS5: `maintenance: crud` on 5/5 entities, `creates: true` on 17/17 act steps). Do not
  declare such fields. Where absence carries meaning, declare a **required enum with an explicit neutral value** (`effect: 'create' |
  'update' | 'transition'`, `mutability: 'appendOnly' | 'mutable'`).
- An **optional free-text field** becomes `string | null` and the model may fill placeholders (`"dummy"`, `"x"`, `"undefined"`) instead
  of `null`. `stripNullOptionalToolArgs` strips only explicit nulls. Keep such fields only when a deterministic normalizer can discard
  junk, or make them conditional on an enum value the gate can check.

Anthropic strict mode keeps optional properties optional (`toAnthropicStrictToolParameters`), which is why the same schema behaves
differently across providers. Design the schema for the stricter dialect.
