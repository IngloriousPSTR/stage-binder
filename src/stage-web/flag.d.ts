// Build flag, replaced at bundle time (scripts/plugin-build-options.mjs).
// false: the community build (the default). true: the stage build, with the
// web-stage features compiled in.
// Always use it directly in an `if (__STAGE_WEB__)` so the bundler can drop
// the whole branch.
declare const __STAGE_WEB__: boolean;
