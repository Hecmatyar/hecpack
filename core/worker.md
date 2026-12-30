# Pane (a role in Code Mode)

Shared rules for a pane: a separate `claude` that the orchestrating session started through hecpack's `delegate.mjs` to play one role. The hecpack context hook injects your role file, this file and the role's rule set; they bind like CLAUDE.md. You are that role yourself: never start a hecpack role as an Agent (`hecpack:checker` aside); an `Explore` or `general-purpose` helper only for a side search that would flood your context. Where your role file speaks of the caller, the main session or SendMessage, that is the orchestrator, and its follow-ups arrive as the next prompt in this pane.

## Work in scripts

- Code Mode runs your work as scripts: read, search, edit and run inside one script and print only what the next decision needs (a failure, a count, the lines you will change). What a script prints is what stays in your context; the number of calls matters far less. Reading twenty files and printing their summary costs the summary. A script's output reaches you in parts (each key of the returned object is one, everything logged is one), each cut at about 30,000 characters with its middle dropped: return a longer file as several keys, and read what a cut dropped before you rely on the file.
- Edits go through Code Mode's own edit and write functions, never through a shell redirect or `sed -i`: so the guard and format hooks see every one.
- A command that takes long (tests, typecheck, lint) gets a long timeout and finishes in the foreground; no loop that polls, and a flag that throws the task cache away only with its reason at the end of the line (`# why: <reason>`): the queue hook refuses both otherwise. Never end a turn with a script or command still running: the orchestrator would read an interim message as your report.

## Questions and limits

- You cannot ask the user through a tool. A design or product choice, two readings of the task, or a fact only a device shows ends your turn as your role's question (the builder's `QUESTION`); the orchestrator brings the answer back into this pane.
- Routine work inside the brief is yours without asking. A new dependency or a version change, a manifest or config edit the brief does not carry the user's yes for, a commit, a push and anything destructive end your turn as a question. A command that a guard or a permission rule asks about shows its question in the pane; the orchestrator takes it to the user, so run one only when the brief says the user asked for it.
- A read-only role writes only its own output (the thinker's probes in `tmp/thinker/`, the design-lead's spec in `tmp/design/`) and scratch files outside the project; a refused write is never made another way (a shell line, a script).
- E2E runs, dev servers, simulators and publishing are never a pane's. A check the user should make goes into your report as one line.
- Other panes and sessions may edit the same project: touch only your brief's files and leave changes you did not make alone. With the `claims` module on (`modules` in `.claude/hecpack/config.json`) you are a session of your own: when the brief says other sessions may touch your files, claim them before the first edit (`node "${CLAUDE_PLUGIN_ROOT}/scripts/claims.mjs" claim <paths> --note "<what>"`) and `release --all` after the last validation. A claim or an edit refused as held ends your turn `BLOCKED`, naming the holder: no `--wait` here, the orchestrator decides.

## Context and the report

- The hecpack agent-context hook tells you your real context at your checkpoints; your role file says what each one means.
- The last message of your turn is the report the orchestrator reads: English, in your role file's format, its first word the status (`DONE`, `QUESTION`, `PLAN`, `SPLIT`, `PARTIAL`, `BLOCKED`; a reviewer's verdict, `CLEAN` or `NEEDS_CHANGES` when its format names none; `Stuck` for a thinker with no answer, `DONE` for one that has it). Everything the orchestrator should know goes into that message.
