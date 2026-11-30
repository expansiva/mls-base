# Skill: Studio tour — adding a guided tour to a Studio panel

A tour is a welcome card shown the first time a person reaches a panel, then a few steps, each one highlighting an element of
the panel with a one-sentence bubble. **The engine is common** (`mls-102027/l2/tour/`, the Studio's shared library, never
loaded by a generated app). **The tours belong to the project that owns the panels**: today `mls-102020/l2/aura/tour/`, and
tomorrow `mls-100554`, `mls-100555` or another front end, each with its own `l2/tour/` folder.

Adding a tour takes four edits (the tour as data, its words, the marks in the panel, and the panel wiring for the offer and
the "?"), plus one test.

Background: `tasks/approval/TASK-102020-studio-onboarding-genome.md` (the engine and the l3 tours),
`tasks/approval/TASK-102020-studio-onboarding-l5.md` (the l5 tours, the chaining, and every fix made after the smokes),
`tasks/*/TASK-102027-studio-tour-common.md` (the move of the engine to 102027).

## The pieces

**The engine, common: `mls-102027/l2/tour/`. Do not add project things here.**

| file | what it is |
| --- | --- |
| `tourCore.ts` (+ `.test.ts`) | pure rules: `TourDef`/`TourStep`/`TourMessages`, seen records, `shouldOffer`, `stepPosition`, `revealMode`, `placeBubble`, `pickText` |
| `tour.ts` | the layer on screen: `offerTour`, `startTour`, `continueTour`, `TOUR_OPEN_TAB_EVENT`, `tourUiText` |
| `tourMessages.ts` | the engine's own words only (Next, Back, Skip, Done, "1 of 3", the "?" title), en/pt/es |
| `tourHelp.ts` | the "?" button: `<collab-tour-help-102027 .tour=${MY_TOUR}>`, with its own CSS (light/dark) |

It imports only 102027 and 102029. A test enforces this, so a front-end project or the shell can never become a dependency
of the engine.

**The tours, with the panel owner, e.g. `mls-102020/l2/aura/tour/`:**

| file | what it is |
| --- | --- |
| `tours.ts` | every tour of the project's panels, as data — the file you add to |
| `tourMessages.ts` | their words, `TOUR_MESSAGES = { en: {…}, pt: {…} }` (English first) |
| `tours.test.ts` | one guard per tour + "every key in both catalogs" |

A new project with Studio panels creates the same three files in its own `l2/tour/` and imports the engine from 102027.

Tours already shipped in 102020, worth copying from:

| tour | panel | shows |
| --- | --- | --- |
| `GENOME_TOUR` | `plugins/selectPage.ts` | `openTab` (steps inside tabs), `advanceOn: 'selection'` |
| `DESIGN_SYSTEM_TOUR` | `plugins/selectDesignSystem.ts` | one tour for three views; marks passed through a section helper |
| `ASSETS_TOUR` | `plugins/selectAssetsMedia.ts` | an empty state that teaches the first step |
| `HEADER_TOUR` → `HEADER_EDITOR_TOUR` | `selectHeader.ts` → `pluginHeaderEditor.ts` | **chaining into the details panel** |
| `MODULE_TOUR` → `MENU_EDITOR_TOUR` | `selectModule.ts` → `pluginMenuEditor.ts` | chaining; one `_renderNav` helper for every view |
| `UX_TOUR`, `MOLECULES_TOUR` | `selectUx.ts`, `selectMolecule.ts` | offered only when the panel has something to show |

## 1. The tour, as data (`<project>/l2/…/tour/tours.ts`)

```ts
import type { TourDef } from '/_102027_/l2/tour/tourCore.js';
import { TOUR_MESSAGES } from '/_102020_/l2/aura/tour/tourMessages.js';

/** The Foo knob (l5): what the person does here, in one line. */
export const FOO_TOUR: TourDef = {
  id: '102020-foo',          // unique across ALL projects: always '<project>-<name>' — see below
  version: 1,                // raise it to offer the tour again to whoever saw an older version
  messages: TOUR_MESSAGES,   // the project's catalog of tour words
  welcome: {
    kickerKey: 'tour.foo.kicker',
    titleKey: 'tour.foo.welcomeTitle',
    lineKeys: ['tour.foo.welcome1', 'tour.foo.welcome2', 'tour.foo.welcome3'],
  },
  steps: [
    { anchor: '[data-tour="foo-nav"]', titleKey: 'tour.foo.navTitle', textKey: 'tour.foo.navText' },
    { anchor: '[data-tour="foo-list"]', titleKey: 'tour.foo.listTitle', textKey: 'tour.foo.listText' },
    // optional per step:
    //   tryKey: 'tour.foo.xTry'     → an "Experimente: …" line in the bubble
    //   openTab: 'ai'               → the panel opens that tab first (see "Steps inside tabs")
    //   advanceOn: 'selection'      → the step completes when an element of the page is selected
  ],
};
```

- **The `id` is unique across ALL projects.** Every tour of every project writes to the same browser record
  (`localStorage['studio.tours']`), so two tours with the same id share their "seen" state: whoever saw one never gets the
  other. **Always prefix the id with the project**: `'102020-genome'`, `'100554-projects'`. The 102020 tours do, and
  `tours.test.ts` checks it. Never change the id of a shipped tour: everyone who saw it would get it again. Raise `version`
  for that instead.
- **One tour per panel, covering every view of it** (list, one item, new). A step whose element is not in the page is skipped
  at once, and the counter ("2 de 5"), the dots, Back and Done count only the steps on screen. So list the steps of all
  views in reading order and let the engine drop the absent ones. Do not make one tour per view.
- Order the steps as the eye reads the panel: navigation first, the action that saves last.
- 4 to 7 steps. Each text is one or two sentences about what the person DOES there, in plain words: no file names, no internal
  codes.

## 2. The words (`<project>/…/tour/tourMessages.ts`)

Add every key to each language of `TOUR_MESSAGES`, with English first, because it is the fallback. The engine picks the language
with `getMessageKey` (`mls.sites.getLanguage`, then the document `lang`). A key missing in that language falls back to English,
and a key missing in English shows the key itself.

```
tour.foo.kicker          'Foo · primeira vez aqui'
tour.foo.welcomeTitle    'Aqui você …'
tour.foo.welcome1..3     three short lines: what the area is, what you do in it, what is safe (undo, preview)
tour.foo.<step>Title     two or three words
tour.foo.<step>Text      one or two sentences
tour.foo.<step>Try       optional: 'Experimente: …'
```

Escape `'` in values. The buttons, the counter and the "?" title are the engine's (`tourMessages.ts` in 102027); do not repeat
them.

## 3. The marks in the panel

Every anchor is a `data-tour="<area>-<thing>"` attribute on a real element of the panel.

- Put it on the element that **has a size**: a card, a section, a button, the navigator. Not on a `display: contents` wrapper
  (its box is 0×0, so the step is always skipped) and not on a node that exists only while hovering.
- **Mark the section in every state it renders in.** Loading, empty and filled are often three different templates (see
  `ux-templates` in `selectUx.ts`). A mark missing from one state makes the step vanish there.
- A section built by a shared helper takes the mark as a parameter: `data-tour=${tour ?? nothing}` (Lit drops the attribute
  for `nothing`). Examples: `_section` in `selectDesignSystem.ts`, `_card` in `pluginHeaderEditor.ts`.

## 4. The panel wiring

**The "?" beside the navigator.** It reopens the tour any time, from the first step, with no welcome:

```ts
import { offerTour } from '/_102027_/l2/tour/tour.js';
import '/_102027_/l2/tour/tourHelp.js';
import { FOO_TOUR } from '/_102020_/l2/aura/tour/tours.js';

html`
  <div class="flex items-start gap-1.5">
    <aura--plugins--nav-header-102020 class="flex-1 min-w-0" data-tour="foo-nav" …></aura--plugins--nav-header-102020>
    <collab-tour-help-102027 .tour=${FOO_TOUR}></collab-tour-help-102027>
  </div>`
```

When the panel has one navigator per view, make one helper (`_renderNav` in `selectModule.ts`), so no view is left without
the "?".

**The offer, once.** On the first render that has something to show:

```ts
// The first time the foos are on screen, their tour is offered (once per version: the engine remembers).
private _tourOffered = false;

updated(changed: Map<string, unknown>) {
    super.updated(changed);
    if (this._tourOffered || !this._loadedSomething) return;
    this._tourOffered = true;
    setTimeout(() => offerTour(FOO_TOUR, { busy: this._saving || this._generating }), 800);
}
```

- The condition is "the panel has content": data loaded, a project set, a selection made. Offered on an empty panel, the tour
  would show almost nothing and then count as seen (`MOLECULES_TOUR` waits for a selected molecule).
- `busy` is anything in progress the tour must not cover: a save, an AI task, a draft or a review on screen.
- If the panel already has `updated()`, put the block at its start. `willUpdate` is the wrong place: the DOM is not there yet.

## Chaining into a panel the knob opens (details panel)

When a knob opens an editor in the details panel on the right ("Editar", "Editar menu"):

1. The knob's tour ends on the button that opens it, with a `tryKey` ("Experimente: clique em Editar e o tour continua no
   editor").
2. The editor gets its own tour, its own `<collab-tour-help-102027>` in its header, and in its `updated()` calls
   `continueTour(KNOB_TOUR, EDITOR_TOUR, { busy })` instead of `offerTour`.
   - If the knob's tour is on screen, it ends as done and the editor's tour starts at step 1, with no second welcome.
   - Otherwise the editor's tour is offered as usual, with its welcome.
3. Use a 600 ms delay in the editor, which is shorter than the knob's 800 ms, so a knob that opens the editor by itself still
   chains correctly.

The engine also searches open shadow roots, so marks inside the details host are found.

## Steps inside tabs (`openTab`)

A step whose element sits in a closed tab names the tab. The engine dispatches `TOUR_OPEN_TAB_EVENT` on `window` with
`{ detail: { tab } }`, and **the panel must listen**: see `_onTourOpenTab` in `selectPage.ts`, added in
`connectedCallback` and removed in `disconnectedCallback`. The tab panels must stay mounted while hidden. The engine then
waits up to 1 s for the element to show; an element not in the page at all is skipped at once.

## 5. The test (`<project>/…/tour/tours.test.ts`)

One guard per tour, like the existing ones:

```ts
test('the Foo tour: every anchor marked in its panel, offered once, reopened by the "?"', () => {
  const tours = read('tours.ts');
  const start = tours.indexOf('export const FOO_TOUR');
  const anchors = [...tours.slice(start, tours.indexOf('\n};', start)).matchAll(/data-tour="([\w-]+)"/gu)].map(m => m[1]);
  assert.equal(anchors.length, 5);
  const panel = read('../plugins/selectFoo.ts');
  for (const anchor of anchors) assert.ok(panel.includes(`data-tour="${anchor}"`) || panel.includes(`'${anchor}'`), anchor);
  assert.ok(panel.includes('offerTour(FOO_TOUR,') && panel.includes('.tour=${FOO_TOUR}'));
});
```

The Genome test in `tours.test.ts` already checks that every `tour.*` key named in `tours.ts` exists in each language of
`tourMessages.ts`. The engine's own tests live in `mls-102027/l2/tour/tourCore.test.ts`.

Run from the project's `l2` folder (e.g. `mls-102020/l2`; use `mls-102027/l2` with `tour/tourCore.test.ts` for the engine):

```
R='C:/Users/Guilherme/Projects/collab-codes/mls-base'
TSX_TSCONFIG_PATH=$R/test/tsconfig.runtime.json ../../node_modules/.bin/tsx --import file:///$R/test/register-hooks.mjs --import file:///$R/test/setup-l2.ts --test aura/tour/*.test.ts aura/plugins/*.test.ts
```

Then run `npx tsc -p tsconfig.frontend.json --noEmit` from `mls-base`. The new tour must add no error.

**Publishing:** when the engine changed, publish 102027 **before** the project that uses it. A missing import blocks the
release (TS2307).

## Traps already paid for

- **Never gate a tour with `isStudioClient()`.** It is true in the Studio embedded in a client server's app, which is where
  the Studio is used and tested. Gating on it once hid every automatic offer. The tours live inside Studio panels, so they
  need no environment gate.
- **Never re-add waiting for absent elements.** Waiting 1 s per missing step made "Next" stall about 3 s on a view with
  three absent steps. Only an `openTab` step waits.
- **Do not count absent steps.** The bubble uses `stepPosition` ("1 de 3"). A hard-coded "n of steps.length" showed jumps such
  as "5 de 7" going to "7 de 7".
- **Scrolling is handled, and never with `scrollIntoView`.** The engine scrolls only the element's nearest scroll area
  (`scrollBy` by `revealDelta`), centered and clear of sticky bars (72 px). `scrollIntoView` also scrolls every
  `overflow: hidden` ancestor; in the menu editor it slid the Studio's splitters and left a white band. Do not add one in a
  panel either.
- **The header of the Studio is not ours.** It is built by the 102041 navs. The "?" goes in the panel, beside its navigator.
- **The engine knows no project.** A project-specific word or rule goes in that project's `tour/` folder, never in 102027.
- **To see the welcome again**, run `localStorage.removeItem('studio.tours')` in the browser console, or raise `version`.
- **Writing the edits with a script:** these files are LF or CRLF depending on the file. Normalize, replace and restore. Never
  put template literals with `${…}` inside `node -e "…"` in bash: write a `.cjs` file instead.
