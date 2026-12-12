---
name: harness
description: Use whenever the user asks for coding work on the repository open in this session, in any wording or language - review the code or a branch ("preciso de uma revisão de código", "revisa meu código"), implement or add something, fix a bug, refactor, plan a change before doing it, or work on a GitHub issue ("faça a issue 12", "#12", the issue's link). The Orchestrator harness does the work through its gates (plan, execute, checks, independent review) and records it in its panel. Do not use for questions, explanations or conversation about the code.
---

The user asked for coding work. Hand it to the Orchestrator instead of doing it yourself. The user never types commands: you run them, in this order, and talk to the user in Brazilian Portuguese.

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/../../dist/cli/index.js"` (called ORC below). The plugin builds it and starts the panel when the session starts, and leaves one line in your context: "Painel do Orchestrator: <url>", or a line saying the build or the panel failed with the log path. If the build failed, tell the user that and the log path, and stop.

1. **Understand the request.** Run `ORC ask "<the user's request, verbatim>" --repo "<repository root>" --json`. If you are sure what kind of work it is, add `--pipeline review-only` (review), `--pipeline plan-only` (only a plan, no code change) or `--pipeline feature` (change the code); otherwise let the harness read the words. The JSON has `ready`, `summary` (already in Portuguese), `pipeline` and `target`. A request that names a GitHub issue ("issue 12", "#12" or its link) is passed as is: the harness reads the issue with gh, takes its body as the specification and its "Critérios de aceite" as the acceptance criteria, and the JSON's `issue` and `summary` name it; the PR closes the issue when merged.
2. **Confirm in one line.** Show `summary` and ask whether to run it. If `ready` is false, show `summary` as the reason and stop. If the user corrects the kind of work, go back to step 1 with the matching `--pipeline`.
3. **Run it** after the user agrees: the same command with `--yes` instead of `--json`, as a background Bash command (it takes minutes). Tell the user the run id from the first line of output and that they can follow it in the panel at the URL from your context (default http://127.0.0.1:4317/). Do not poll; wait for the command to finish.
4. **Report the result** in Portuguese, short:
   - Review: read the `review-report.md` path printed after "Resultado:" and give the verdict, the checks, and the findings by severity as `file:line - problem`. Offer to fix the blocking findings: that is a new request (step 1) asking to fix them, with `--pipeline feature`.
   - Plan: read the `plan.md` path and summarize the subtasks and risks.
   - Implementation: give the status, the branch, the PR link if there is one, and the cost.
5. **If the run stops waiting for the user** (the output says "aguardando" and suggests a next step), explain why in one or two sentences and ask what to do. Then run, in the background, only what they chose:
   - approve the plan: `ORC approve <id>`; reject it: `ORC reject <id> --note "<reason>"`
   - a run waiting at intake asks to approve the commands in the repository's `.orchestrator/flavor.yaml` for this machine: list them for the user before asking; the same `approve`/`reject` answers it
   - give guidance to an escalated run: `ORC guide <id> "<their words>"`
   - deliver what exists as a draft: `ORC draft <id>`; stop: `ORC abort <id>`

Never edit files, commit or push yourself in this flow, and never skip the confirmation in step 2: each run spends the user's quota.
