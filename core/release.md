# Release: the project is live

Loaded when the project has `.claude/hecpack/release.md`, which holds its facts: what is live, the environments, the deploy order, how versions move. Those facts win.

- **Released clients and stored data keep working.** Every client already out (an installed app, a build in store review, an open tab, a consumer of the API or package) goes on reading and writing the same data, and data written before the change stays readable. A break of this is a violation in review.
- **Expand, migrate, contract**, each step once the one before is live: first the server and its validation accept the old shape and the new one; then the writer starts using the new one, and stored data is migrated where it must be; the old shape is removed last, when no supported client writes or reads it.
- **Server validation only widens**, and an API only grows: a new endpoint, an optional parameter, a new answer field; nothing is renamed, retyped, made required or dropped before the contract step.
- **No new field inside an object older clients rebuild**: they write it back from the fields they know and erase the new one. It goes into a new top-level field or record, once the save path is checked to keep fields it does not know.
- **A new value of a closed set** (a type, a status, a role) ships only when older readers have a safe answer for an unknown one (shown as «other», hidden, the narrower right).
- A copy kept on a device or in a cache is versioned: a changed shape is read again or converted, and unsent edits are carried over.
- **A change that cannot keep this goes to the user before code**, with the options (a forced update, both shapes side by side, waiting) and what each costs.
- **Deploys** follow the order in the project's file, and only the user starts them; the report lists the steps the change needs, in that order. **Before a deploy command is given, or its result accepted, check that it may go out now**: what is live, what the command would change, and that every client already out works with it. The verdict comes first, then the command, and what was not checked is named. An agent touches only the environments that file allows; any other, live data first, is the user's. Versions move as that file says.
