// The role this Claude Code process plays. scripts/delegate.mjs starts a pane (a separate `claude` in herdr or
// tmux, core/panes.md) with HECPACK_ROLE=worker and HECPACK_AGENT=<role>; a session the user sits at has
// neither, and every hook behaves there as if panes did not exist.

export const PANE_ROLES = ['builder', 'reviewer', 'thinker', 'slice-reviewer', 'design-lead'];

/** The hecpack agent a pane plays (`hecpack:builder`), or undefined outside a pane. */
export const paneAgent = (env = process.env) =>
  env.HECPACK_ROLE === 'worker' && PANE_ROLES.includes(env.HECPACK_AGENT) ? `hecpack:${env.HECPACK_AGENT}` : undefined;
