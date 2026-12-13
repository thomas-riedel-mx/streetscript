# The Amplify skill of the AWS Agent Toolkit: installed and used

Streetscript was written and deployed by an AI coding agent (Claude, by Anthropic) working for the
repository owner. The agent followed the `aws-amplify` skill of the
[Agent Toolkit for AWS](https://github.com/aws/agent-toolkit-for-aws) from the first deployment on.
This page states exactly what was installed where, and what the skill was used for.

## Installed

The skill was installed with the AWS CLI in AWS CloudShell, the machine every `aws amplifygen3`
command for this app was run on:

```
$ date -u
Sun Dec 13 08:50:20 AM UTC 2026
$ aws agent-toolkit add-skill --skill-name aws-amplify --agent claude-code --region us-east-1
  Installed aws-amplify (v3) to Claude Code — ~/.claude/skills.
exit code: 0
installed at: /home/cloudshell-user/.claude/skills/aws-amplify
```

Screenshot of that session: [add-skill-cloudshell-2026-12-13.jpg](agent-toolkit/add-skill-cloudshell-2026-12-13.jpg).

Two things about this that a reader should know:

- The agent does not run inside CloudShell; it drives CloudShell through a browser. CloudShell has
  no coding agent of its own, so `add-skill` first answered `No supported AI coding agents found`.
  The folder `~/.claude` was then created by hand so that the Toolkit had a place to install to.
  The command also needs `--region us-east-1` (`AgentToolkit is only available in us-east-1`).
- Before that installation, on 12 and 13 December 2026, the agent read the same skill from a clone
  of the Toolkit's own repository (commit `3d26129`). Both copies are version `v3` and hold the
  same 98 reference files by name. 72 of the 99 files are identical byte for byte; 27 differ
  (the repository was ahead of, or behind, the published skill; the differences were not read).

## Used

What the skill's files decided in this project:

| Decision in the app | Skill file it came from |
|---|---|
| Deploy with `aws amplifygen3 create` / `deploy`, `preview` first, `production` only after the owner's explicit yes | `SKILL.md` (Critical Rules 2 and 3), `getting-started.md` |
| A static Vite site plus a small Node.js server behind `/api`, packaged with `@aws-amplifygen3/adapter-nodejs --route /api --static-dir dist` | `getting-started.md` (Framework Adapters) |
| No cron job, no serverless function, no WebSocket: the server fetches a new place inside the request, and the browser has its own fallback | `backend-available.md` (Not available), `troubleshooting-runtime.md` (60 second limit) |
| The schema is one file in `migrations/`, named `<14 digits>_<name>.sql`, never edited after it was applied | `backend-migrations-create.md` |
| The table has row level security on, no grant and no policy, because only server code may touch it; the public Data API answers `42501` | `SKILL.md` (Backend Rules 4 and 5), `backend-migrations-create.md` |
| Server code connects to Postgres with `@aws-amplifygen3/db-js` and `pg`, with no password or key stored anywhere | `backend-database-orm.md`, `backend-endpoint.md` |
| Add the backend to the app that was already online by adding the `backend` block and running a CLI `deploy` | `backend-add.md`, `backend-deploy.md` |
| Sign-up and sign-in switched off with `backend.auth.emailAndPassword.enabled: false`, because the app has no accounts | `backend-auth-config.md` |
| The app must keep working while the backend is paused (free plan: after 7 days without use) | `backend-environments.md`, `what-not-to-do.md` |

The checks that go with these decisions are in `scripts/selftest-server.ts` (run with `npm test`).
