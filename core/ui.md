# UI: components, look, strings, rendering

How a UI is built, for React and its relatives first; the rules hold for any component framework. Loaded beside `code.md` when the stack has a UI, for the same readers: `code.md` holds the general rule, this file what it means on a screen.

## Components

- **Build UI like a construction kit.** Split a component into small parts (a block, a row, a slot layout, a hook) that are combined by composition (slots, `children`) instead of one component that knows everything. Each file imports only what is related by meaning and its markup starts near the top. A file past the kit limits (`limits.kitLines` and `limits.kitImports` in the `hecpack-arch` block of `.claude/hecpack/architecture.md`, else `/hecpack:arch`'s defaults; `--check` reports it as `kit-size`) is split by meaning, not grown. Splitting into meaningful parts is not a one-off abstraction.
- **Dumb and smart.** Shared dumb components are pure functions of their props: structural props in, and what they compute or format from them (a number, a date, a percent) stays inside. They never reach real data: no store, data hook or smart part. The device and display environment is not data (language, theme, units, the clock, the window size): a block reads it itself. A smart part takes the domain object, derives its own data through the domain's functions and hands the blocks raw values, so formatting moves down into the block, never up into smart parts or domain models. Dumb blocks that belong together may join into a bigger dumb block by meaning, never into a many-prop composition. An assembly only composes smart parts; when several of them need one value it computes it once and passes it down; no wrapper that only forwards fields.
- **The simplest path in a component**: a one-caller hook or wrapper is inlined; a derived value is computed in render, never copied into state and kept in step by an effect; an effect only connects to something outside the UI, and what a user's action causes runs in its handler. Lifetime decides where state lives: needed while no screen shows it, a domain store; by every open copy of a widget, its shared scope; by one copy, its own state. Context (the selected item, the mode) comes through props.

## Look

- **Design first**: UI built from an approved design repeats it exactly (layout, sizes, shapes, colours, accessibility labels and test ids); a design value with no token gets a new token, not the nearest existing one. Departures come only afterwards and with the user's word; when matching the design is impossible or risky, say so with the reason before building anything else. The one exception: an approved design that breaks the design system or the platform's rules is built the simple clean way, each departure listed in the report. Once built, the code leads: a later change to that screen is made in the code first (`workflow.md` § Design).
- **No phantom spacing**: elements sit by the design system's own layout; a gap, margin, padding or nudge is added only where the design needs it, never to «tune» a look.
- «Not loaded yet» is never drawn as «empty»: an empty state shows only once the data has arrived and there is none.
- Icons and other visuals are never invented or hand-drawn: they come from the design the user points to or from the project's icon set; when nothing fits, ask.
- A validation error shows under its field, never as a popup; an editor waiting on a save stays open with its edits when the save fails.

## Strings

- Every added or changed UI string fits its slot in every language the project ships. Find where it renders first: in a tight slot (a button, tab, badge, chip, menu item, title) a translation stays within the design language's width; flowing text (body, alerts, toasts) needs no budget. Use the platform's own word for a standard control in that language, the grammatical form the slot calls for (a button is a verb, a label a noun), and plural forms for a count; one word used in two slots gets two keys. A string that does not fit is shortened in this order: rephrase it as a native speaker would there; use only the abbreviations the system's own UI uses; else keep the best natural phrase and report it with a layout option (a second line, a wider element). Never an invented abbreviation, dropped meaning or «…». Write every locale yourself, remove a deleted or renamed key from every language, and end with one line naming the tight strings, so the user can check them.

## Rendering

React and similar. Fix each where the task touches it, unless the project's compiler or framework already rules it out (check, do not assume). Never in a component or hook:

- a subscription for a value not shown now (the part that shows it subscribes, and is rendered only while it shows) or needed only in a handler (read it there);
- a selector that computes (filter, sort, map) or returns a new array or object on every call: select the raw value and derive from it, memoized where it costs;
- a list whose rows have no memo boundary, or a whole form or list re-rendered on every keystroke;
- a listener, a timer or a closed modal per list item: one for the list, given the item it is about;
- a clock finer than what is shown (a tick a second under a label in minutes);
- with the React Compiler on, a `try` / `finally`, or a `&&`, `?:` or `?.` inside a `try`: it leaves the whole function unmemoized without an error (use `promise.finally`, move the expression out);
- work for a hidden screen, tab or closed panel.

## Tests of screens

- UI follows the UI tests the project already has (component tests where the suite has them), else it is checked by the user and by e2e. Never a composition test (which child or hook renders where) or one that pins design values.
- **E2E tests** are written from the design spec (`workflow.md` § Design): the scenario from its behaviour, the selectors from its test ids and labels, app code read only for what a spec cannot give (a seed shape, a helper). For a design not built yet, a spec that lacks a behaviour, id or label is completed first, never filled in from the code; for a built screen the test may take it from the code, and the report names those spec gaps. A test id the test needs and the code lacks is added to the code in the same task; a code test id is never renamed to match a spec. Data comes from the seed, never from the spec's examples.
- A feature on several platforms gets a test on each in the same task; shared logic is no reason to skip one, only a real block, named in a comment next to the test.
- A new screen or main action gets its smoke check in the same task; every route and main menu entry is opened by a smoke test or listed as exempt with the reason.
- One selector convention across the suite: test ids in one stable format, names matched exactly, never by substring. Screenshots only of key states, with no dynamic data (dates, counters, relative times) in the frame.
- Steps fire when the screen is ready, never after a fixed wait, and no wait stands before a tap whose runner already waits for its target; after an action that writes to the server, a test never reloads or leaves the page before it shows the write landed.
