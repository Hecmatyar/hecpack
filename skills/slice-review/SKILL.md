---
name: slice-review
description: Wide top-down review of the project's features, started only by the user, in a project set up by hecpack at standard or deep. With a feature named (/hecpack:slice-review payments) it reviews that feature whole, changed or not; with none (optional scope words such as "without the admin") every uncommitted change of app code, each touched part at the level the user confirms (0 simple, 1 module, 2 flow). Module contracts come first, then the inside (data flow, one mechanism, excess code, bugs, contradictions, drifts). Clear fixes go to builders at once, disputed points to the user; accepted contracts are kept in the feature notes. Its readings run no tests and review no test code.
argument-hint: "[a feature to review whole, or scope words: what to leave out]"
disable-model-invocation: true
allowed-tools: Bash(git status:*), Bash(git diff:*), Bash(git log:*), Bash(mkdir:*), Bash(wc:*), Bash(node:*), Read, Grep, Glob, Agent, SendMessage, Write, Edit
---

# hecpack slice-review

The per-task `hecpack:reviewer` checks one diff, and only when asked; this is the review of a batch or of a feature (`workflow.md` § Builder and review). The change says what was touched, the user says at which level each part is read, and what is read is judged on its modules and data flow, not on its diff. Never start it on your own; a request in other words («audit the uncommitted changes») is the same thing. No reading runs or opens a test: tests follow the code, written by the builder of each fix.

It needs a project set up by hecpack at `standard` or `deep` (`level` in `.claude/hecpack/config.json`): without the config, or at `lite`, say so in one line and stop.

**The scripts prepare and carry, you judge.** `review.mjs` writes each reading's brief and `agents/slice-reviewer.md` says how it reads: add neither to a brief of your own. The reports you read yourself, whole; the fix is the project's usual builder run.

**At most three features are open at a time**, each with its own run folder. A feature's questions go to the user the moment its reports are read, never saved up for a round, and the next feature's readings start as soon as one closes, whatever waits for an answer. The state note (§ 4) is written before every long wait, so the run can be paused or handed on at any point.

Reply in the user's language; briefs, reports and notes are in English. The scripts stand in `${CLAUDE_PLUGIN_ROOT}/scripts/`; run each as `node "${CLAUDE_PLUGIN_ROOT}/scripts/<name>.mjs"`, below by its name alone.

## 1. Scope (no diff read but the lines of a doubt)

**App code only**: the source folders, the server code and the access rules of the project's layout (`stack.md` § Layout, `project-map.md`). `.claude/`, docs, tooling, build and editor config are out, whatever changed there: no reading, no `/code-review`, no line in the list. `levels.mjs` leaves out `.claude/` and docs by itself; the rest goes as `--without`.

**Scope words become globs**: what the user leaves out is `--without '<glob>'`, repeated and quoted (`*` stays inside a folder, `**` is any depth, a folder takes everything under it), the same for `levels.mjs` and `bundle.mjs`. The files stay context, never judged. A glob no file matches is refused: fix it.

**Named**: the user names what to review.

- Match the words to targets yourself: a feature, or `<feature>/<module or folder>` for a part of a large one; `bundle.mjs` with an unknown name prints the names there are. Several targets when the words cover them; two readings that lead to different code: ask, with the targets as options. Code no feature holds together: write its feature note first (`code.md` § One mechanism, its paths in backticks), then take it by that name.
- It is reviewed whole, whatever git says: level `feature`, `--whole`. No list and no wait: one line to the user with the targets the words became, the number of bundles and ~tokens.

**Batch**: they name nothing, or only what to leave out; the uncommitted changes pick the features.

- `levels.mjs [--without '<glob>']…` prints the size of the change, then each touched feature with its changed modules: a hint of the level, what decided it, what the script is in doubt of, the paths; then the files no feature takes, the tests (not reviewed) and what is out of scope. A doubt its name does not settle: `levels.mjs --doubts <feature>[/<module>]… [the same --without]` prints the changed lines it stands on, the only lines of the change you read.
- **Levels** go to a part of a feature, not to the feature as a whole:
  - **0 simple**: the look, texts, comments, a formula, a condition inside a function → `/code-review`, below.
  - **1 module**: what other code relies on changed: what a module takes or returns, when it fires → the module and its callers.
  - **2 flow**: how the parts work together changed: a dependency between modules added or removed, who writes or reads the data, the shape of stored data, sync, merging, deletion, access rules → the whole path of that data, never the whole feature.
  - **3 whole feature**: only when the user names it.

  An import alone decides nothing: a shared style or helper is one and is level 0; a condition in an access rule, or whose record wins a merge, has none and is level 2. The script hints, you judge by the change itself.
- **The list, before anything starts**: a numbered line a part: what changed, your level with its reason in a few words, the number of readings (one a feature and level, one more per ~80k tokens of code; one run for all of level 0); under it the total beside the size of the change. Then end the turn: the user confirms or moves levels («ok», «3 → module»); what they leave out goes to level 0. No bundle, agent or pane starts before that answer. Readings beyond the list (a `continue`, a bugs-only one) go on without a question, said in one line. What no review has read yet (`review.mjs coverage`) is never added to a batch: the user names it.
- **Level 0 and the other group** (app code no feature takes) get the built-in `/code-review` as their only review, one run a batch over both; a part of level 1 or 2 is not given to it. One `general-purpose` subagent (in your own session it would fill your context) runs the skill `code-review` with `high --max-findings all <paths>`, never `--fix`, and writes `tmp/handoff/slice-other/code-review.md`: the findings, then which paths the run opened and which not. Code and access rules go first, generated files are left out; what was not read goes into a second run or is named in the report. Where that skill is missing, one `hecpack:reviewer` gets the same paths, and you save its answer there. Check each finding at its `file:line` yourself; a real one is fixed, asked or held as any other (§ 2).
- Never while a builder still edits the batch's files.

## 2. Who decides

- **Nothing is dropped to save tokens**: no cap on what a reading reads or reports, no text cut without a line saying what and where the whole is. A budget (80k tokens a bundle, ~12 files a builder's brief) only says where the work is split. A step left out is said at once, with why.
- **Clear fixes go at once**, with no question, large ones too: a fix that leaves the code smaller or simpler, look and behaviour unchanged, is clear everywhere; one that adds code or complexity only once the code proves the fault. **Disputed ones wait for the user**, and a clear fix on the same lines waits with them.
- **Asked is only what a person sees or what touches their data.** Any other disputed point you weigh and settle yourself, and the report names it. A change they would see is shown before it goes in.
- **A question is one per cause**, never one per finding, in the user's language and plain words, and stands alone: numbered steps with the screen or command and who does what, what they see, what each answer costs and what waits on it, your pick. Where the report lacks one of these, ask its reading (SendMessage to its agent). In a dialog the question itself still names the screen and the case in full words, never a label.
- **A rare or unverified finding is held**, never removed: weigh its harm before its rarity (what one person or one file can break for everyone is fixed). The user sees each one with its reason, an unverified one with what would settle it; one they want fixed joins the builder's brief.
- **What was not reached** has a type: `reading` goes to a fresh reading (§ 3, 3); `device`, `run`, `user` and `feature` go to the user by their id, with what would settle them. An open question `feature:<name>` is put to that feature's first reading by the script while its round is still to come, else reported.
- **The user's answers are kept** in `.claude/hecpack/review/settled.md`, so that nothing is asked twice: every later brief carries the lines of its feature, and a settled point the code does not hold yet comes back marked `settled`. The first answer makes the file:

  ```md
  # Settled

  ## Every feature
  - 2026-01-31 · nothing is released yet, no older version is protected

  ## Twins
  - `apps/admin/src/price.ts` = `apps/shop/src/price.ts`

  ## cart, orders
  - 2026-01-31 · the empty cart keeps its coupon (`src/cart/cartStore.ts`): stays («people come back to it»)
  ```

  «Later» also goes to the backlog's `tech-debt.md` (`session.md` § Backlog). A behaviour a feature note states with no line here is asked, never reported as the user's decision.

## 3. The steps

`F = tmp/handoff/slice-<feature>`, the run folder: the bundles, a brief and a report a task (`F/<task>-brief.md`, `F/<task>.md`), nothing else to keep. Every agent is fresh, never a fork; models and efforts by `workflow.md` § Models.

1. **Bundles**: `mkdir -p F`, then `bundle.mjs <feature>/<module>… --level module|flow [--without …] --out F > F/bundles.txt` with the modules of the confirmed list by their names (`'<feature>/(server)'` quoted), the parts of another level by a second call that appends (`>> F/bundles.txt`); for a named review `bundle.mjs <feature> --whole --out F > F/bundles.txt`. `review.mjs packs F/bundles.txt` prints a line a reading; the line ends with `bugs: yes` where a second, bugs-only reading pays. Never read a bundle.
2. **Read**: for each line `review.mjs read <feature> --pack <n> --words "<the user's words on the scope, or «every uncommitted change»>" --save`, and with `--bugs` besides where it says `bugs: yes`; it prints `brief: F/read-<n>-brief.md` and `report: F/read-<n>.md`. Then one `hecpack:slice-reviewer` a brief, all of a feature in one message, at most six at work at once (one at a time when the plan's limits are tight). The prompt is one sentence with the brief's path as printed: «Your brief is `<path>`: read it whole and do what it says.» `review.mjs show` finds its cost by that path.
3. **Not reached**: a report with `reading` items goes on: `review.mjs continue <feature> read-<n> --save`, a fresh agent; its own report the same way, until the command answers `… reached everything` (exit 2). An item that comes back unchanged goes to the user by its id. An agent that ended without its report is started again from the same brief, once.
4. **Read the reports**: `review.mjs findings <feature>` is the index: a line a finding (`read-1 3 · BUG (high) · src/cart/total.ts:12 · quick · clear · …`) under clear, disputed and held, the open questions, what was not reached, the files two reports name (possibly one cause). Then read each report whole. Decide which findings are one cause, what is clear and goes now, what is asked, what is held. A finding you doubt goes back to its reading as a message, not into the brief: you open no code yourself. The questions go out now (§ 2); the clear findings do not wait for them.
5. **The builder**, one a feature (two on disjoint files when the findings name more than ~12), once none of its files is in another unfinished builder's brief or in a feature being read, or, with `claims` on, held by another session (`claims.mjs list`). Small fixes of several features that change no behaviour may share one brief. First `review.mjs snapshot F/before --file <path>…`, every file the findings' `Plan:` lines name. The brief is yours, `F/fix-brief.md`, the prompt names it as in step 2, and it holds no more than:
   - the reports' paths and the findings to apply as `read-1 3, 5; read-1-bugs 2`: the builder reads their words and `Plan:` lines there, you retype none; findings of one cause named together; the user's answers in their words; what is not in this run;
   - «Re-check every item at its `file:line` before fixing it. Drop, with one line why, an item that does not hold, that adds code its fault does not need, or that changes behaviour beyond what its line says. End with `QUESTION` instead of editing when a fix turns out to change what a person sees or what is stored or sent beyond what its line says, or needs a choice between two readings.»
   - «Tests are yours, in the same run: for a BUG first its case, seen red, then the fix. Every test and e2e file the change made untrue is brought to what the code does now (`callers.mjs --tests <path>#<name>` finds them); an expectation changes only for what an item asked. A fix adds no link that the contract of its files (`contract.mjs lines <file>…`) does not allow.»
   - «Write the report to `F/fix.md` too, a line per item beyond the usual ones: `read-1 3 · done` or `read-1 3 · dropped: <why>`; then where there is one `Departure:`, `Contract: <module> · add|remove <line>`, `Outside:` (a fault beside the items, left as it is), `Device:` (a check only a person can make), `Twin:`.»
   - `validation: none`: its own test files and the architecture check, no more (step 8 is the one validation).

   An answer that comes later, or a `QUESTION` answered, goes to the same builder (`workflow.md` § Roles, «Follow-ups»), else to a fresh one with the report's path.
6. **Check the run** by the builder's report alone, never its diff. `review.mjs findings <feature> --out F/fix.md` prints the findings no builder report names: each is sent, asked, held or said to the user, none forgotten. `Device:` lines go to the backlog's `checks.md`.
7. **A `hecpack:reviewer`** only when the change is risky: a change of behaviour, code that sends, receives, merges, deletes or saves data, access rules, server code, a dropped item, a `Departure:`, an edit beyond the list, a large item. `review.mjs snapshot F/before --diff [--file <a new file>]…` writes `F/before.diff`; the brief `F/review-brief.md` holds the findings applied (paths and numbers), the builder's report, that diff, and «Did each fix do what its finding says, and did it change what is sent, received, merged, deleted or saved beyond it? Is a test bent to fit the code? Lines of other sessions in a shared file are named, not judged.» Save its answer as `F/review.md`; its findings go to the builder. Any other change has the builder's tests and step 8 as its check.
8. **The wave's validation**, once no builder is at work and no fix is owed: `validate.mjs --files <every file the wave's builders changed>`, one run for all its features. Its failures go to **one fresh builder, all in one brief**: the failure lines as printed with the log's path, the reports of the builders whose files they name, «fix each at its cause; a test is changed only when a report says that behaviour was meant to change; run the failed files alone». Then only the failed checks are run again; a second red round is told to the user. `OUTSIDE` is another session's: named, it does not hold the wave. Nothing is reported as done before this.
9. **The contract**, when a reading or a builder gave lines for it: `review.mjs contract <feature> [--out F/fix.md]… > F/contract.md` joins what the readings gave, with the `Contract:` lines of every builder report named by `--out`, in the order the builders ran; `contract.mjs accept <feature> F/contract.md` writes it into the feature note. It refuses while the code breaks the contract (the fixes come first), until `--answered` once the user answered its disputed lines, or `--agreed`, on their word, where it goes against the accepted one or leaves a wrong link in the code. From then on the architecture check holds the code to it. Run the `git add` line it prints for a new note only where the project lets you.

- **Small fixes are the builder's too**: a comment, a reviewer's finding, a fix you see yourself go to the feature's builder. A feature whose findings are comments and docs alone has none: you apply those, and their files join the validation.
- **A round is for the listed findings and what the fix itself broke.** A fault beside them (`Outside:`) goes into the state note and joins the next wave, the last one takes what is left; only one that loses data, or that the fix makes worse, goes at once.
- **A move, a shared export or type, an access rule** two briefs need goes first and alone, with a typecheck after it: the next builders stand on it.
- Never edit a report. Never wait by a timer or a loop: an agent's end is notified.

## 4. After the feature

- **The state note** `tmp/handoff/slice-review-<YYYY-MM-DD>.md`, from the first step on, one block rewritten in place: the goal in the user's words, base, scope and globs, the confirmed list, where each feature stands and what it owes, the run folders, the agents at work, the answers given; with its line in `plans.md` (`session.md` § Backlog). A later session goes on from it and `review.mjs show <feature>`, the steps of a run folder: a brief with no report is started again.
- **Docs**: a feature note or doc that lies, or a note a reading proposed, you write at once: the code as it is, not the fixes.
- **Held findings** go to `.claude/hecpack/review/held.md`, a `- ` line each with its `file:line` and reason under `## <feature>`. A `tech-debt.md` line a finding names as `known:` is deleted once it is fixed.
- **The look back**: `review.mjs note <feature> held|failed|change "<one line>"` three times: what held, what failed (every step you did by hand, every dropped fix), what to change next time. The third writes the round's entry with its cost into `.claude/hecpack/review/history.md`: never type an entry. Later work on the feature: `review.mjs after <feature> "<one phrase>"`.
- **The report**, in the user's language, one screen: the result in one line; the fixes by class (BUGs with severity, then FLOW, CONTRADICTION and DRIFT, DEBT, comments; place and one phrase each), done and dropped; the questions that wait, as options with your pick; what you settled yourself; the contract accepted or changed; what is held, not reached or open, by id; what went to the backlog and why; what no reading covered; the validation; the table of `review.mjs table <feature>`.
- When the last feature is closed: the `plans.md` line goes, then `handoff.mjs archive slice-review-<YYYY-MM-DD>`.

## With panes (`panes: true`)

The same steps; `review.mjs` starts the agents, as panes (`panes.md`), and no `read --save` is needed. A step's jobs go into a file, a JSON array (`F` written out), and one call sends them, waits and writes every report into `F`:

```json
[
  { "read": 1, "words": "<the user's words>" },
  { "read": 1, "words": "<the user's words>", "bugs": true },
  { "continue": "read-1" },
  { "task": "fix", "message": "F/fix-brief.md", "role": "builder", "snapshot": { "folder": "F/before", "files": ["src/cart/total.ts"] } },
  { "task": "review", "message": "F/review-brief.md", "role": "reviewer", "after": ["fix"], "snapshot": { "folder": "F/before", "diff": true } },
  { "task": "fix-2", "message": "<the answer>", "pane": "fix" }
]
```

- `review.mjs run <feature> --jobs <file> [--cap 6]` with the longest timeout there is; cut off, the same call goes on. `--cap` holds so many panes at once, for the readings; builders go without it. Its last line is `nothing is owed` (exit 0) or `owed: …` with why (exit 3): `blocked` and the other states go by `panes.md`, then the same call again; a job whose `after` ended in `QUESTION` or another open report is given again with an `after` that names the turn which answered it. A fourth feature's readings wait inside the call by themselves, so those of every confirmed feature may start together, one call a feature.
- `review.mjs run <feature>` with no jobs sends what is still owed; `review.mjs collect <feature>` takes the open panes after a killed script or a new session and starts none; `review.mjs stop <feature>` ends the waiting when the user steers, the panes stay open.
- The builder's brief leaves out «Write the report to `F/fix.md` too»: the script takes it. When the feature is done, close its panes: `delegate.mjs close --pane <id>`, by `delegate.mjs list`.
