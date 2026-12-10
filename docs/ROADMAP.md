# Roadmap do Orchestrator

Acompanhamento da execução. As decisões e o porquê de cada escolha estão no plano completo:
`~/.claude/plans/linear-crafting-salamander-of-08f35bd6-6236-4c11-9d4c-43640f39f409.md` (decisões D1–D25).

**Legenda:** `[x]` feito · `[~]` parcial · `[ ]` pendente · `[!]` bloqueado (ver "Pendências do usuário")

**Regra de trabalho:** cada atividade é pequena (30 min a 2 h) e termina com testes, lint e typecheck verdes. Este arquivo é atualizado ao fim de cada issue.

---

## Pendências do usuário

| # | Ação | Desbloqueia | Status |
|---|---|---|---|
| U1 | `claude update` (mínimo 2.1.293) | Opus 5.5 no plan, advisor (M1-04), `orc doctor` verde | [ ] (está em 2.1.148) |
| U2 | `brew install gh gitleaks` + `gh auth login` | Entrega por PR, check de segredos, `orc review --pr N` | [ ] |
| U3 | `sudo chown -R 501:20 ~/.npm` | `npm ci` no worktree sem cache temporário; `npx eslint` no review-only | [~] (ainda há pastas root em `~/.npm/_cacache`) |
| U4 | Identidade do git | Commits | [x] |
| U5 | Aprovar o M1 (ordem abaixo) | Início do M1 | [x] |
| U6 | OK para os runs reais das golden tasks (M2-11) | Primeiro relatório de evals | [ ] |

---

## M0 — Fatia fina ponta a ponta

**Objetivo:** flavor Node, uma tarefa, todos os gates, só CLI.
**Resultado:** run real no fixture concluído por US$ 0,033 (run 0005, plan e execute no Haiku 5.5, review no Sonnet 5.5).

| ID | Issue | Status | Observação |
|---|---|---|---|
| M0-01 | Bootstrap do repositório | [x] | |
| M0-02 | `orc doctor` | [x] | |
| M0-03 | Schemas dos artefatos | [x] | |
| M0-04 | Run store | [x] | |
| M0-05 | Motor de estados (Maestro) | [x] | |
| M0-06 | GateRunner (`claude -p`) | [x] | |
| M0-07 | Config Assembler + isolamento | [x] | |
| M0-08 | Workspace por run | [x] | |
| M0-09 | Plugin `orchestrator-core` | [x] | planner, executor e reviewer validados no run real; retro só com testes simulados |
| M0-10 | Flavor `node` | [~] | check de segredos ainda não rodou de verdade (U2) |
| M0-11 | Repo-fixture + tarefa golden | [x] | |
| M0-12 | Gate plan | [x] | |
| M0-13 | Gate execute | [x] | |
| M0-14 | Gate verify | [x] | |
| M0-15 | Gate review | [x] | |
| M0-16 | Gate fix + guardas | [x] | |
| M0-17 | Budget guard | [x] | |
| M0-18 | Gate deliver | [~] | sem remote: branch local; PR real depende de U2 |
| M0-19 | CLI de controle humano | [x] | |
| M0-20 | Gate retro mínimo | [x] | |
| M0-21 | Baseline | [x] | ainda sem medições registradas |
| M0-22 | Ponta a ponta + replay | [~] | run real e replay feitos; falta PR com CI verde (U2) e plan com Opus 5.5 (U1) |

### Guia do repositório (CLAUDE.md em 4 camadas)
- [x] `CLAUDE.md`: comandos, invariantes da arquitetura (com onde cada uma é garantida), camadas, proibições, definição de pronto, armadilhas
- [x] `.claude/rules/` por área: maestro, gates, schemas, prompts, flavors
- [x] Skills manuais: `/new-gate`, `/new-check-parser`, `/close-issue`
- [x] Garantias: `test/architecture.test.ts`, deny em `.claude/settings.json`, hook `Stop` (`scripts/stop-check.mjs`) que não roda dentro de gates (`ORCHESTRATOR_GATE=1`)

### Para fechar o M0 (depois de U1 e U2)
- [ ] Primeiro commit do repositório (branch `m0`)
- [ ] Rodar `orc doctor` e confirmar tudo OK
- [ ] Run real com o plan em `claude-opus-5-5` e o check de segredos ativo
- [ ] Run real num repo com remote: PR aberto e reexecução sem PR duplicado
- [ ] Reavaliar o Sonnet 5.5 como planner (no 2.1.148 mandou saída estruturada vazia)
- [ ] Registrar 3 tarefas de baseline (`orc baseline`) e rodar `orc report`

---

## M1 — Economia e robustez

**Objetivo:** modo automático, advisor, escalonamento, pipelines avulsos, lições, notificações.
**Meta mensurável:** a mesma tarefa no modo `quick` custa menos de 30% do `standard`.

### M1-01 — Modo automático no intake (D21, momento 1) [x]
- [x] Regras determinísticas em `src/gates/mode.ts`: palavras, critérios, arquivos citados, áreas sensíveis (limiares iniciais, calibrar com a baseline)
- [x] `mode` e `mode_reason` no `run.json`; evento `mode.decided` com a origem (rules, classifier, fallback, override, diff)
- [x] Classificador Haiku (`agents/classifier.md`, sem ferramentas, esforço baixo, teto US$ 0,02) só quando as regras empatam; se falhar, `standard`
- [x] `--mode` como override (só ele vai para o `request.json`)
- [x] Testes unitários das regras e ponta a ponta (quick, classificador, fallback, override)
- Extra: `config.yaml` parcial agora é mesclado com os defaults (antes, faltar um gate quebrava)

### M1-03 — Plano enxuto no `quick` [x]
- [x] Plan com `--effort low` no modo `quick`, mesmo schema
- [x] Prompt do planner: no `quick`, 1 subtarefa salvo necessidade clara
- [x] Testes: flags e prompt por modo

### M1-02 — Profundidade do review pelo diff (D21, momento 2) [x]
- [x] Regra pós-execute: `skip` (quick, diff ≤ 3 arquivos/40 linhas, sem fix) / `standard` (Sonnet) / `deep` (`review_deep_model`, Opus) para caminho sensível, diff > 10 arquivos/300 linhas ou modo `full`
- [x] Modo e profundidade só sobem; `review_depth` gravado no `run.json` e no corpo do PR
- [x] Review dispensado = gate `skipped` com resultado `pass` (sem mudar o pipeline)
- [x] Testes: diff pequeno pula o review; `src/auth/` força Opus e sobe o modo para `full`

### M1-05 — `blocked` com replanejamento e escalonamento de modelo [x]
- [x] `blocked` → o planner reescreve só a subtarefa (sessão do plan retomada, ferramentas só de leitura, mesmas validações), uma vez; o executor continua na mesma sessão. Segundo bloqueio → `awaiting_human`. Original guardado em `plan-original.json`
- [x] Checks vermelhos: 1º fix com o modelo do executor (cache quente); verify vermelho de novo → modelo de fix (Sonnet), evento `model.escalated`. Achados do review vão direto ao Sonnet
- [x] Guarda de estagnação nos checks espera um fix no modelo mais forte antes de chamar o humano (o limite de 2 fixes continua)
- [x] Testes ponta a ponta dos quatro fluxos + unitário da guarda

### M1-06 — Pipelines `plan-only` e `review-only` + gates avulsos [x]
- [x] `pipelines/plan-only.yaml` e `pipelines/review-only.yaml` (intake sem worktree: `setup: false`; deliver com `strategy`)
- [x] `orc plan "<pedido>" --repo X`: planeja lendo o checkout do usuário e entrega `plan.md` nos artefatos do run
- [x] `orc review --repo X [--base main] [--acceptance ...]`: checks + review da branch atual contra a base, sem worktree nem alterações; entrega `review-report.md`. Sem plano, os critérios vêm de `--acceptance` (AC-1..n)
- [!] `orc review --pr N` (depende de U2)
- [x] `orc clean` nunca remove o checkout usado por runs plan-only/review-only
- [x] Testes ponta a ponta com git real e Claude simulado (5 casos)

### M1-07 — Seletor de lições e revisão [x]
- [x] Formato de lição (frontmatter da seção 6.3 do plano) com schema; lê os arquivos que o retro já grava
- [x] Seletor: status ativo + gate + escopo (global, flavor, projeto pelo repo) + `applies_when` (globs/keywords), top-8 e até 1.500 tokens
- [x] Lições entram no fim do prompt de sessões novas (nunca em `--resume`), contador `loaded` e evento `lesson.loaded`
- [x] `orc lessons review` / `approve <id> [--globs] [--keywords]` / `retire <id> --reason`
- [x] Testes do seletor (ordenação e corte por tokens), do ciclo de vida e ponta a ponta
- Desvio do plano: todas as lições ficam em `~/.orchestrator/lessons/{candidates,active,retired}`; as de projeto são filtradas pelo `repo`. Nada é escrito no repositório do usuário

### M1-08 — Higiene de contexto medida [x]
- [x] `context_tokens` por gate no `run.json`: tokens do primeiro turno da última sessão nova do gate (sessões retomadas não contam); aparece no `orc status`
- [x] `orc doctor --repo X` soma CLAUDE.md + .claude/CLAUDE.md + CLAUDE.local.md e falha acima de ~1.500 tokens ou 200 linhas por arquivo (sinaliza @imports)
- [x] Testes (pipeline com sessão simulada e doctor)

### M1-09 — Notificações e idioma [x]
- [x] Notificação do macOS (`osascript`, textos passados como argv) ao pausar, falhar ou concluir; `notifications: false` desliga
- [x] Textos das notificações seguem `language` (pt-BR ou en). O CLI continua só em pt-BR (D25: saída para o usuário em pt-BR)
- [x] Testes com o notificador simulado

### M1-11 — Relatório de custo por modo [x]
- [x] `orc report` ganha a tabela por modo (runs feature, custo e tokens médios dos concluídos, % do standard) e a linha da meta "quick < 30% do standard"; a tabela por tarefa × baseline continua acima
- [x] Testes

### M1-10 — Skills para uso interativo [x]
- [x] `/orchestrator-core:plan` e `/orchestrator-core:review` no plugin, só invocáveis pelo usuário (`disable-model-invocation`), reaproveitando os prompts do planner/reviewer via `${CLAUDE_SKILL_DIR}`
- [x] Smoke test de carga: probe só até o `init` (sem custo) mostra as duas skills com namespace; teste estrutural no vitest
- [x] Invocação real de `/orchestrator-core:plan` (Haiku, US$ 0,006): `${CLAUDE_SKILL_DIR}` é expandido no 2.1.148. Ler o prompt do agente fora do repo pede permissão no uso interativo (em `dontAsk` precisa de `--add-dir` com a pasta do plugin)

### M1-04 — Advisor Opus no execute (D24)
- [x] `advisors` na config (padrão: execute → Opus 5.5; `advisors: {}` desliga), `--advisor` passado ao `claude -p`
- [x] Por gate no `run.json`: consultas (`server_tool_use` "advisor") e parcela do custo (`modelUsage` do resultado); aparece no `orc status`
- [x] Testes (assembler e ponta a ponta com sessão simulada)
- [!] Teste real com advisor (depende de U1: claude ≥ 2.1.293). Com o 2.1.148 atual, use `advisors: {}` no `config.yaml` para runs reais

### Para fechar o M1 [x]
- [x] Runs reais em 2026-12-10 (claude 2.1.148; plan/execute Haiku 5.5, review/fix Sonnet 5.5, sem advisor), tarefa `node-api-health`. Gasto total ~US$ 0,21
  - `quick`: 2/2 ok, média US$ 0,008. `standard`: 3/4 ok, média US$ 0,041. **quick = 19% do standard: meta atingida**
  - A economia veio quase toda do review pulado pela regra do diff (o review Sonnet é ~75% do custo do standard). O plano enxuto não pôde ser medido de verdade porque o plan rodou em Haiku, não em Opus. Remedir com Opus depois do U1
  - Modo automático escolheu `standard` para esta tarefa (classificador Haiku, US$ 0,002). O classificador não tem ferramentas e citou arquivos que não leu; a decisão foi razoável, mas o motivo não é confiável
  - `orc plan` (US$ 0,003) e `orc review` (US$ 0,043) funcionaram sem tocar no checkout
- [x] Problemas do harness achados e corrigidos (com testes):
  - Executor Haiku omitia `blocked_reason`/`files_changed` depois de um `summary` longo (5 tentativas de StructuredOutput, run pausado). `summary` passou a ser o último campo e o prompt exige os quatro campos. A sessão já contaminada não se recupera com `resume`; um run novo passou
  - Relatório do review-only dava "changes requested" quando o check nem rodou (dependências ausentes). Agora: "inconclusive" + seção "Checks that could not run"
- [!] Ambiente: ainda há pastas com dono root em `~/.npm/_cacache` (ex.: `index-v5/ee`); `npx eslint` falha com EACCES. Corrigir com `sudo chown -R $(id -u):$(id -g) ~/.npm`
- [ ] Atualizar o plano (D-decisões) se o usuário quiser registrar os números

---

## M2 — Painel e evals

**Objetivo:** ver e controlar os runs num painel local, e medir qualidade e custo com tarefas golden.
**Saída verificável:** `orc serve` abre o painel, que mostra runs ao vivo e aprova um plano; `orc eval` gera um relatório por commit do harness.
**Ordem:** M2-01 → 02 → 03 → 04 → 05 → 06 → 07 → 08 → 09 → 10 → 11.
**Dependências novas (previstas na seção 11.3 do plano):** `hono` + `@hono/node-server` (API e SSE), `react` + `react-dom` + `@xyflow/react` (painel e grafo), `vite` + `@vitejs/plugin-react` + `tailwindcss` + `@tailwindcss/vite` (build do painel). shadcn/ui fica de fora por enquanto: Tailwind puro basta para 5 visões.

### M2-01 — API local somente leitura [x]
- [x] `src/server/app.ts` (Hono 5): runs, run, artefatos, custos, pipelines
- [x] Segurança: só `127.0.0.1`, `Host`/`Origin` checados, token aleatório por `orc serve` (comparação em tempo constante), ids e nomes de arquivo por regex, `/api` desconhecido = 404
- [x] Testes com `app.request` (`test/server.test.ts`)

### M2-02 — Eventos ao vivo (SSE) [x]
- [x] `GET /api/runs/:id/events` com `Last-Event-ID`/`?after=` e acompanhamento do log (polling de 500 ms)
- [x] Teste: replay a partir de um seq e evento novo chegando

### M2-03 — Ações pelo painel [x]
- [x] `POST /api/runs` e `approve/reject/guide/draft/resume/abort`, reaproveitando `commands.ts`; corpo validado com Zod
- [x] Runs conduzidos em segundo plano, um por repo (o lock por arquivo não distingue runs do mesmo processo); `drive()` ganhou um `AbortSignal` para o abort do painel
- [x] Testes com Claude simulado (run plan-only real pelo servidor, repo ocupado = 409, abort por sinal, orientação)

### M2-04 — `orc serve` e base do painel [x]
- [x] `ui/` com React 19 + Vite 8 + Tailwind 4 + React Flow 13; `npm run build` gera `dist/ui`; token no HTML
- [x] `orc serve [--port 4317] [--open]`
- [x] Typecheck (`ui/tsconfig.json`) e lint cobrindo `ui/`; teste do HTML com token; teste de arquitetura: o painel só importa tipos de `src/`; regra `.claude/rules/server.md`

### M2-05 — Visão Runs + novo pedido [x]
- [x] Lista com atualização a cada 3 s e formulário (pipeline, modo, critérios, base, orçamento)

### M2-06 — Detalhe do run: grafo e timeline [x]
- [x] Grafo do pipeline com status por gate (clique abre o gate); timeline via SSE com caminhos relativos ao worktree
- [x] Layout, redutor de eventos e textos testados (`test/ui-lib.test.ts`)

### M2-07 — Detalhe do gate [x]
- [x] Artefatos do gate, ferramentas usadas, lições carregadas, modelo, custo, tokens, contexto inicial, advisor

### M2-08 — Aprovações e custos [x]
- [x] Inbox com as decisões por estado (mesmas regras do CLI) e contador no menu
- [x] Custos do mês por gate, modelo (advisor separado) e modo
- [x] Conferido com capturas headless sobre os runs reais do M1

### M2-09 — Golden tasks
- [x] 6 tarefas em `evals/tasks/` sobre o fixture `node-api`: `health` e `user-by-id` (feature), `trailing-slash` (bugfix), `not-found-helper` (refactor), `body-tests` (teste faltando), `create-user` (validação). Cada uma com critérios e grader (`src/evals/tasks.ts`):
  - testes escondidos em `evals/tasks/<id>/hidden/`, copiados para `test/__grader__/` só na hora de avaliar, junto com a suíte do próprio repo;
  - mutantes (para "teste faltando"): bugs que os testes do repo precisam pegar
- [x] `test/evals.test.ts`: cada grader falha no fixture original e passa com a solução de referência (`evals/tasks/<id>/reference/`), que também passa no typecheck; avaliar não deixa rastro no repo

### M2-10 — `orc eval`
- [x] `orc eval [--tasks ...] [--mode ...] [--budget ...]`: cada tarefa num repo novo (`~/.orchestrator/eval-repos/`), sem intervenção humana; aplica o grader na worktree do run; grava `evals/results/<harness_sha>.json` (aprovado = run concluído e grader ok, custo, tokens, modo, iterações de fix, intervenções, `dirty` se o harness tinha alterações não commitadas). Sem commit no harness, o arquivo é `uncommitted.json`
- [x] `orc eval report`: resumo por commit do harness (taxa, US$ médio, US$ por tarefa aprovada, intervenções) e tabela por tarefa com a baseline
- [x] `test/eval-run.test.ts`: Claude simulado, git e grader reais

### M2-11 — Primeira rodada real de evals
- [!] Rodar as golden tasks com Haiku/Sonnet e registrar o resultado (depende de U6)

## M2 a M4 (resumo)

| Milestone | Objetivo | Status |
|---|---|---|
| M2 | Painel web (Hono + SSE + React), 5–10 golden tasks, relatório baseline × Orchestrator | [~] (detalhado acima) |
| M3 | Flavor Angular, promoção de lição para lint/hook, `orc mine` | [ ] |
| M4 | Shadow mode, revisão de modelos e limiares com dados, flavor não-dev | [ ] |

Cada milestone é detalhado em atividades pequenas, como o M1 acima, ao fim do anterior.

---

## Histórico

| Data | Evento |
|---|---|
| 2026-12-10 | Plano aprovado (Fases 1 e 2) |
| 2026-12-10 | M0 implementado; primeiro run real concluído (US$ 0,033) |
| 2026-12-10 | Guia do repositório: CLAUDE.md, regras por área, skills manuais e garantias |
| 2026-12-10 | M1-01, M1-03, M1-02: modo automático e profundidade do review |
| 2026-12-10 | M1-05: replanejamento de subtarefa e escalonamento de modelo no fix |
| 2026-12-10 | M1-06: `orc plan` e `orc review` (pipelines plan-only e review-only) |
| 2026-12-10 | M1-07: seletor de lições e `orc lessons` |
| 2026-12-10 | M1-08: contexto inicial por gate e orçamento do CLAUDE.md no doctor |
| 2026-12-10 | M1-09: notificações do macOS |
| 2026-12-10 | M1-11: relatório por modo |
| 2026-12-10 | M1-10: skills interativas; M1-04: advisor ligado no execute (teste real depende de U1) |
| 2026-12-10 | M1 fechado com runs reais: quick = 19% do standard (US$ 0,008 vs 0,041) |
| 2026-12-10 | M2-01 a M2-08: `orc serve` e painel (runs, run, gate, aprovações, custos) |
| 2026-12-10 | M2-09 e M2-10: 6 golden tasks com graders escondidos; `orc eval` e `orc eval report` |
