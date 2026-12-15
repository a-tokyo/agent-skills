#!/usr/bin/env bash
# claude-shim.sh: sourced by run-arm.sh (and selftest-shim.sh). write_claude_shim <out> <real-claude> <calls-log>
# [guard-plugin] writes the `claude` a build finds first on its PATH:
#
#   - it logs one timestamp per call to <calls-log>;
#   - it drops --no-session-persistence: cost metering (scoring/cost.py) reads usage from session logs under
#     $HOME/.claude/projects, and a builder's executor started with that flag leaves none, so its spend went
#     uncounted;
#   - with <guard-plugin> (a hooked factory arm), a `-p` call without --plugin-dir is an executor or judge the
#     build started: the shim puts `--plugin-dir <guard-plugin>` first and exports CSA_EXECUTOR=1, so the
#     factory's kill guard covers it even when the builder forgot (phase-3.md 3.4) and the plugin's finish and
#     subagent guards stay inert there. Calls with --plugin-dir (the builder itself) and subcommands without -p
#     (`claude plugin eval`) pass through unchanged.
#   - with <token-file>, a call that inherits no credential loads CLAUDE_CODE_OAUTH_TOKEN from it: Claude Code does
#     not pass that variable to the commands a build runs, so the build's executors, judges and gate (nested
#     `claude -p`) were not logged in on subscription auth, while an ANTHROPIC_API_KEY reached them. On that
#     auth a nested --dangerously-skip-permissions becomes --permission-mode auto (an org policy can refuse bypass).
write_claude_shim() {
  local out="$1" real="$2" calls="$3" plugin="${4:-}" token="${5:-}"
  cat >"$out" <<SHIM
#!/bin/sh
printf '%s\n' "\$(date +%s)" >>"$calls"
if [ -n "$token" ] && [ -z "\${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ -z "\${ANTHROPIC_API_KEY:-}" ] && [ -f "$token" ]; then
  CLAUDE_CODE_OAUTH_TOKEN="\$(cat "$token")"; export CLAUDE_CODE_OAUTH_TOKEN
fi
print=0 loaded=0
for arg do
  shift
  case "\$arg" in
    -p|--print) print=1 ;;
    --plugin-dir|--plugin-dir=*) loaded=1 ;;
  esac
  if [ "\$arg" = "--dangerously-skip-permissions" ] && [ -n "\${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ -z "\${ANTHROPIC_API_KEY:-}" ]; then
    set -- "\$@" --permission-mode auto; continue
  fi
  [ "\$arg" = "--no-session-persistence" ] || set -- "\$@" "\$arg"
done
if [ -n "$plugin" ] && [ \$print = 1 ] && [ \$loaded = 0 ]; then
  set -- --plugin-dir "$plugin" "\$@"
  CSA_EXECUTOR=1; export CSA_EXECUTOR
fi
exec "$real" "\$@"
SHIM
  chmod +x "$out"
}
