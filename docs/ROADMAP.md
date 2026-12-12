# Roadmap do Orchestrator

Acompanhamento da execução. As decisões e o porquê de cada escolha estão no plano completo:
`~/.claude/plans/orchestrator-decisions.md` (decisões D1–D25).

**Legenda:** `[x]` feito · `[~]` parcial · `[ ]` pendente · `[!]` bloqueado (ver "Pendências do usuário")

**Princípio de produto:** o dev não executa comandos. Ele usa o harness pelo painel ou por um pedido em linguagem natural no Claude Code. O CLI `orc` é o motor por baixo (testes, evals, automação), não a interface. Uma capacidade só está pronta quando dá para usá-la pelo painel ou por prompt.

**Regra de trabalho:** cada atividade é pequena (30 min a 2 h) e termina com testes, lint e typecheck verdes. Este arquivo é atualizado ao fim de cada issue.

---

## Pendências do usuário

| # | Ação | Desbloqueia | Status |
|---|---|---|---|
| U1 | `claude update` (mínimo 2.1.293) | Opus 5.5 no plan, advisor (M1-04), `orc doctor` verde | [x] (2.1.341) |
| U2 | `brew install gh gitleaks` + `gh auth login` | Entrega por PR, check de segredos, `orc review --pr N` | [ ] |
| U3 | `sudo chown -R $(id -u):$(id -g) ~/.npm` | `npm ci` no worktree sem cache temporário; `npx eslint` no review-only | [~] (ainda há pastas root em `~/.npm/_cacache`, ex.: `index-v5/ee`) |
| U4 | Identidade do git (`~/.gitconfig` ainda com user.name "Seu Nome"; o 1º commit usou "Lucas Camargo" só na chamada) | Commits | [~] |
| U5 | Aprovar o M1 (ordem abaixo) | Início do M1 | [x] |
| U6 | OK para os runs reais das golden tasks (M2-11) | Primeiro relatório de evals | [x] |

---

## Próximos passos (combinado em 2026-12-11)

1. Usuário: U2, U3 e U4 (uma vez).
2. Uso diário sem comandos (M2-15): painel abrindo sozinho, build automático na primeira vez, "revisar e depois corrigir" pelo chat, aprovação pelo chat validada.
3. Medir a meta de economia: run real até o PR, 3 tarefas de baseline, custo do chat numa sessão interativa (fecha M0/M1).
4. Em paralelo, as correções pequenas do M2-14 (seta de gate pulado, motivos em pt-BR, arquivar runs antigos).
5. Depois: o resto do M2-14 e o M3, este só depois de algumas semanas de uso real.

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

### Para fechar o M0 (U1 feito; o resto depende de U2)
- [x] Primeiro commit do repositório (`f158167`, na `main`)
- [ ] Rodar `orc doctor` e confirmar tudo OK (U2)
- [ ] Run real com o plan em `claude-opus-5-5` e o check de segredos ativo (U2 para o gitleaks)
- [ ] Run real num repo com remote: PR aberto e reexecução sem PR duplicado (U2)
- [ ] Reavaliar o Sonnet 5.5 como planner (no 2.1.148 mandou saída estruturada vazia; desbloqueado, `claude` agora é 2.1.341)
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
- [ ] Teste real com advisor (desbloqueado: U1 feito, `claude` 2.1.341)

### Para fechar o M1 [x]
- [x] Runs reais em 2026-12-10 (claude 2.1.148; plan/execute Haiku 5.5, review/fix Sonnet 5.5, sem advisor), tarefa `node-api-health`. Gasto total ~US$ 0,21
  - `quick`: 2/2 ok, média US$ 0,008. `standard`: 3/4 ok, média US$ 0,041. **quick = 19% do standard: meta atingida**
  - A economia veio quase toda do review pulado pela regra do diff (o review Sonnet é ~75% do custo do standard). O plano enxuto não pôde ser medido de verdade porque o plan rodou em Haiku, não em Opus. Remedir com Opus depois do U1
  - Modo automático escolheu `standard` para esta tarefa (classificador Haiku, US$ 0,002). O classificador não tem ferramentas e citou arquivos que não leu; a decisão foi razoável, mas o motivo não é confiável
  - `orc plan` (US$ 0,003) e `orc review` (US$ 0,043) funcionaram sem tocar no checkout
- [x] Problemas do harness achados e corrigidos (com testes):
  - Executor Haiku omitia `blocked_reason`/`files_changed` depois de um `summary` longo (5 tentativas de StructuredOutput, run pausado). `summary` passou a ser o último campo e o prompt exige os quatro campos. A sessão já contaminada não se recupera com `resume`; um run novo passou
  - Relatório do review-only dava "changes requested" quando o check nem rodou (dependências ausentes). Agora: "inconclusive" + seção "Checks that could not run"
- [!] Ambiente: `npx eslint` falha com EACCES por pastas root em `~/.npm` (ver U3)
- [ ] Opcional: registrar os números em `~/.claude/plans/orchestrator-decisions.md` se o usuário quiser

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
- [x] 6 golden tasks com a configuração alvo (claude 2.1.341: plan Opus 5.5, execute Haiku 5.5 + advisor Opus, review/fix Sonnet 5.5), sem gitleaks (U2). Resultado em `evals/results/f158167.json` (marcado `*`: correção dos plugins embutidos ainda não commitada)
  - 3/6 aprovadas, mas o grader escondido passou nas 6: todo código entregue estava certo. As 3 reprovações são atrito do harness (abaixo)
  - US$ 1,08 no total; média US$ 0,18 por run; US$ 0,36 por tarefa aprovada
  - O plan no Opus foi o gate mais caro nos runs aprovados (US$ 0,04 a 0,12, contexto de 17 mil a 31 mil tokens em cache)
  - O advisor não foi consultado nenhuma vez (0 chamadas em 6 runs), nem no run em que o Haiku travou
- [x] Correção feita durante a rodada: o claude 2.1.341 carrega 6 plugins embutidos (`cc-plugin-*`) que a checagem de isolamento barrou. Agora cada sessão os desliga via `--settings` (lista em `disabled_builtin_plugins` no config); a checagem continua estrita

### M2-13 — Correções da primeira rodada de evals
Decisões do usuário (2026-12-10): o review julga os critérios do pedido; a proteção de testes aceita acréscimos; comandos do executor sem pipe/echo, sem ampliar a allowlist.
- [x] `trailing-slash`: com critérios no pedido, o review julga só esses (os do plano orientam o executor); o planner não cria critério sobre local de arquivo, nome de teste ou estrutura
- [x] `body-tests`: a proteção de testes só marca teste existente alterado ou removido (`git diff --numstat`); acrescentar testes num arquivo existente passa
- [x] `create-user`: o planner recebe a lista de comandos permitidos e o plano é rejeitado por código se o `verify_cmd` usar pipe, `;`, redirecionamento, `$` ou comando fora da allowlist; executor e fix rodam só o comando simples, sem git
- [x] Segunda rodada (mesmo commit com as correções, ainda não commitadas): **6/6 aprovadas, 0 intervenções, US$ 0,86** (antes 3/6, 3 intervenções, US$ 1,08). Resultado da 1ª rodada em `evals/results/f158167.json`; a 2ª ficou no scratchpad porque teria o mesmo SHA
- [x] Custo do plan no Opus (12 runs): 45% a 75% do custo dos runs limpos (US$ 0,04 a 0,12). Composição estimada: saída 45% a 55% (pensamento é ~55% a 60% dos tokens de saída), escrita de cache 35% a 45% (o Claude Code grava cache de 1 hora, a 2× o preço de entrada), leitura de cache ~10%. O planner lê só 2 a 7 arquivos; o prefixo do prompt é reaproveitado entre runs (o 1º run da hora grava ~11 mil tokens, os seguintes 2 mil a 6 mil). Alavanca restante: esforço do plan no modo standard (hoje o padrão do Opus 5.5, medium; o quick já usa low)
- [x] Advisor: funciona em `-p` (teste com pedido explícito: Haiku consultou o Opus, US$ 0,038 por consulta, ~30× o custo do Haiku). Nos 12 runs o Haiku não precisou consultar. Sem mudança: forçar consulta custaria mais que o replanejamento que ela evitaria
- [ ] Experimento proposto (precisa de OK, ~US$ 0,80): plan standard com esforço low, medido com a eval contra a 2ª rodada
- [ ] `create-user` ainda custa US$ 0,46: o review (Sonnet) achou problemas reais em `src/server.ts` (leitura do corpo sem tratamento de erro) e o fix levou 2 iterações. Não é atrito do harness; observar nas próximas rodadas

### M2-12 — Benchmark visual e redesenho do painel
Feedback do usuário (2026-12-10): o visual do painel atual é datado ("parece de 2005"). As telas funcionam; o problema é o acabamento. A pesquisa de UI da Fase 1 (seção 9.1 do plano) falhou por limite de uso e nunca foi verificada.
- [x] Benchmark com referências reais: Langfuse, Arize Phoenix, Temporal Web UI, Vibe Kanban, Linear; depois, a pedido do usuário, grafos de execução (LangGraph Studio, Dify, AI SDK Elements Workflow sobre React Flow, Langfuse trace graph)
- [x] Para cada referência: o que copiar e o que evitar (registrado no canvas de direções)
- [x] Direções em mockup estático no canvas https://claude.ai/artifact/5LJBhcRDovtJdGNF3joPBs (A console escuro, B linha do tempo clara, C workspace de agente, C escuro, C escuro com aba Grafo). **Escolhida: C escuro + aba Grafo** (2026-12-10)
- [x] Design system: tokens em `ui/src/index.css` (neutros quentes, um acento laranja, cores de estado só para estado), tema escuro padrão e claro por botão na lateral, fontes do sistema (o painel não busca nada na rede). Componentes base em `ui/src/components.tsx`. shadcn/ui avaliado e não adotado: traria dependências (Radix) para poucos componentes simples
- [x] Telas reimplementadas: lateral com runs, novo pedido, run em duas colunas (atividade por gate à esquerda; abas Mudanças, Grafo, Checks, Plano, Review à direita), gate, aprovações, custos. Diff próprio (`ui/src/lib/diff.ts`, sem `diff2html`) com os achados do review dentro do código e marca de "resolvido depois". Grafo vertical com cartões, setas por estado (percorrida, ao vivo, laço com contagem, gate humano) e as opções "ao vivo" e "seguir gate ativo". Rota nova `GET /api/runs/:id/diff` (branch contra a base, cortada em 4 MB) e tetos por gate no detalhe do run
- [x] Validar com screenshots (Chrome headless sobre os runs da 2ª rodada) e com o usuário no navegador, com um run real (0014, quick, US$ 0,10, 27s). 1º retorno aplicado: o topo do run virou só um mini fluxograma (gates concluídos, laço do fix embaixo, "Abrir grafo"); o "Novo pedido" ficou só com pedido, pipeline e modo. O repositório vem de `orc serve --repo <caminho>` (padrão: a pasta onde o serve roda), mostrado no subtítulo; critérios saem do próprio pedido

### M2-14 — Evolução do painel (follow-ups do redesenho)
O M2-12 entregou a direção C escura com a aba Grafo. Estes itens ficaram de fora ou apareceram no uso real (run 0014). Ordem sugerida: correções, depois o que mais tira atrito do dia a dia.

**Correções**
- [ ] Grafo e faixa do topo: um gate pulado (review no quick) acende a seta que entra nele como percorrida. Tratar `skipped` como "não percorrido" na seta e mostrar o motivo do pulo no cartão
- [ ] Motivos vindos do motor (modo, profundidade do review, notas de evento) aparecem em inglês; mapear para pt-BR na exibição, mantendo o artefato em inglês (D25)
- [x] Menu "Aprovações" removido da barra lateral: runs que esperam o dev aparecem no topo da lista, no grupo "Precisa de você" (contador, borda amarela e o que falta: "aprovar o plano", "bloqueado em execute"). A rota `/approvals` continua existindo
- [ ] Runs antigos parados em "aguardando você" (0004, 0006, 0007 da 1ª rodada) ocupam o grupo "Precisa de você": ação de arquivar ou abortar direto da lista

**Fluxo de trabalho**
- [ ] Aprovar o plano dentro da tela do run (faixa no topo quando o run pausa), sem ir para Aprovações; mostrar o plano ao lado da decisão
- [ ] Clicar num gate abre um painel lateral com o detalhe (artefatos, chamadas de ferramenta com resultado, tokens de contexto) em vez de trocar de página; a página de gate ainda é o layout antigo só com as cores novas
- [ ] Novo pedido: escolher o repositório entre os já usados, sem reiniciar o `orc serve`; critérios de aceite, base e orçamento na área "Avançado" (que já existe para o modo, M2-15)
- [~] Lista de runs: grupo "precisa de você" feito; faltam busca, filtro por status e o grupo "rodando"
- [ ] Atualização ao vivo da lista por SSE em vez de polling a cada 3s; rolagem automática da atividade enquanto o run roda

**Diff e review**
- [ ] Diff lado a lado como opção; recolher trechos sem mudança; árvore de arquivos para runs grandes
- [ ] Realce de sintaxe (avaliar `shiki` ou similar: é dependência nova, justificar pelo ganho de leitura)
- [ ] Ancorar achados pela citação (`quote`) quando as linhas mudaram depois do review, não só pelo número da linha
- [ ] Marcar concordo/discordo por achado (amostragem humana do plano, seção 4.2) e guardar como dado para evals do reviewer

**Visões novas**
- [ ] Custos com gráficos (por dia, por gate, por modelo) e progresso contra um teto mensal
- [ ] Evals no painel: resultados por commit do harness (`evals/results/*.json`), lado a lado com o baseline
- [ ] Lições (M3): candidatas para aprovar ou aposentar, e quais foram carregadas em cada gate

**Qualidade**
- [x] Logo "Fluxo com laço" (escolhido entre 5 conceitos do board "Logo · 5 conceitos"): três etapas em fila e o laço review ⇄ fix em laranja; componente `Logo` com versão ótica abaixo de 28 px (traços mais grossos, nós mais espaçados) e favicon SVG que acompanha o tema claro/escuro do navegador
- [ ] Pacote do painel passa de 500 kB por causa do React Flow: carregar o grafo sob demanda (code splitting)
- [ ] Responsividade abaixo de 1280px (hoje as colunas empilham sem cuidado) e checagem de contraste do tema claro
- [ ] Atalhos de teclado (próximo/anterior run, trocar aba)
- [ ] Script de capturas do painel no repositório (Chrome headless via CDP, sem dependência nova) para comparar o visual antes e depois de cada mudança

### M2-15 — Uso sem comandos (painel + linguagem natural)
Hoje boa parte do harness só é alcançável por `orc <comando>`. Meta: o dev instala uma vez e daí em diante só conversa ou clica.

- [x] Pedido em linguagem natural no Claude Code: plugin `orchestrator` (skill `harness`, acionada pelo modelo em todo pedido de trabalho de código; perguntas continuam com o Claude normal) roda `orc ask`, confirma em uma linha, roda em background e resume o resultado em pt-BR. Tipo do pedido por regras em código (`classifyIntent`, sem LLM antes do run; no chat o modelo pode passar `--pipeline`). Validado com run real 0015: "preciso de uma revisão de código" → skill acionada sozinha → confirmação → review de mudanças não commitadas (2 achados major corretos: rota sem tratamento de erro e sem teste) → oferta de corrigir. Custo: run US$ 0,056 + dois turnos de chat Sonnet US$ 0,34 (o chat pesa mais que o run; avaliar uma skill mais enxuta)
- [~] Aprovações e orientação pelo chat: a skill explica a pausa e roda `approve`/`reject`/`guide`/`draft`/`abort` com confirmação; falta validar num run real
- [ ] "Revisar e depois corrigir" pelo chat: o "corrige" depois de uma revisão leva os achados do `review.json` direto ao executor (hoje vira um pedido genérico de implementação)
- [ ] Medir o custo do chat numa sessão interativa real (os US$ 0,34 do teste vieram de sessões `-p` novas, que pagam o contexto inteiro); se continuar alto, enxugar a skill
- [x] Revisão de mudanças não commitadas: o review-only olha commits da branch + não commitado + arquivos novos juntos (`target: worktree`, do merge-base até o disco), sem tocar no índice; "Nada para revisar" só quando não há nenhum dos dois
- [x] Painel com caixa única: o pedido em texto vira o cartão "Entendi" (tipo trocável num clique, alvo, arquivos/linhas, etapas, "Rodar revisão"); modo só em "Avançado" para implementação. Mockup aprovado (board "Novo pedido em linguagem natural")
- [x] Painel sempre disponível: o hook `SessionStart` do plugin roda `orc panel`, que sobe `orc serve` desacoplado na porta 4317 se ainda não estiver no ar (reconhecido pela meta do token) e registra o repositório da sessão em `~/.orchestrator/repos.json`. O servidor sem `--repo` usa os repositórios conhecidos (sessões + runs, mais recente primeiro; `GET /api/info` devolve `details` com a origem). No painel, o "Novo pedido" tem o seletor "Em <repositório>" (lista com caminho e "Claude Code · agora" / "run 0017 · ontem"); `POST /api/intent` aceita só um repositório da lista. Hook fora das sessões do próprio harness (`ORCHESTRATOR_GATE`/`ORCHESTRATOR_BASELINE`). Mockup "Painel sempre no ar" aprovado
- [ ] Reiniciar sozinho um painel de versão antiga quando o harness atualiza e não há run ativo
- [~] Ações que hoje só existem no CLI levadas ao painel: lições (aprovar/descartar/aposentar) feitas na página Memória (M2-16); faltam retomar, limpar worktrees, evals e baseline
- [x] `orc doctor` como checklist no painel: página "Ambiente" (`GET /api/doctor`, resultado guardado 5 min, "Verificar de novo" força), com o que falta primeiro, para que serve cada item e o comando com botão de copiar; item "Ambiente · N pendências" na barra lateral; aviso no topo do novo pedido só quando falta algo que impede runs de passar (hoje o gitleaks). Mockup "Ambiente" aprovado
- [~] Instalação em um passo: `.claude-plugin/marketplace.json` na raiz; marketplace de caminho local carrega o plugin no lugar, então a skill acha o motor em `${CLAUDE_PLUGIN_ROOT}/../../dist`. Instalar em escopo de usuário (em escopo de projeto o plugin entraria nas sessões de gate e a checagem de isolamento falharia). Build automático no hook `SessionStart`: na primeira vez e sempre que o checkout muda de commit (`dist/.build-stamp`), com `npm ci` se faltar `node_modules`; log em `~/.orchestrator/logs/build.log`. Falta validar a instalação do zero numa sessão interativa real
- [ ] Notificação do macOS abre direto a aprovação no painel

### M2-16 — Ver o contexto de cada etapa e a memória de aprendizado
Pedido do usuário: ver o harness funcionando por dentro (o que cada etapa leu do repositório, quais lições carregou e por quê). Mockups aprovados (boards "Run · aba Contexto" e "Memória de aprendizado").

- [x] Evento `context.assembled` por sessão de Claude (em `callClaude`): agente, modelo, sessão nova ou retomada, tokens do primeiro turno, partes estimadas (agente, instruções do repo, lições, pedido), instruções do repo (`CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` só quando importado com `@AGENTS.md`, `.claude/rules` com `paths` casados contra os arquivos do plano), cada lição ativa no escopo com a decisão (`loaded`/`other_gate`/`no_match`/`over_cap`) e o que casou, seções do pedido, arquivos da tarefa e o que a sessão de fato carregou (plugins, MCP, ferramentas, violações)
- [x] Aba Contexto no run: chips por etapa e por sessão, barra de composição do contexto inicial, instruções do repo, lições carregadas e não carregadas com o motivo, entradas, isolamento; cada etapa da atividade ganha a linha "contexto: CLAUDE.md · 1 lição · 12.448 tokens", que abre a aba
- [x] Página Memória (`/memory`, contador de candidatas na barra lateral): candidatas, ativas e aposentadas, com regra, porquê, exemplo e run de origem; aprovar (com globs e palavras opcionais), descartar e aposentar (`GET /api/lessons`, `POST /api/lessons/:id/approve|retire`, Zod e id validado)
- [x] Prova de ponta a ponta (2026-12-11, claude 2.1.341): sondas de US$ 0,0004 a 0,0012 com as flags das etapas confirmam que a sessão lê `CLAUDE.md` e regras sem `paths`, e não lê `AGENTS.md` sem import. Pelo painel: lição "Wrap request body reads" aprovada com `src/**` + "body"; run 0002 (pedido digitado na caixa única, "Rodar") carregou a lição em plan, execute e review (contador `loaded: 3`) e o `CLAUDE.md` em todas as etapas; o executor envolveu a leitura do body em try/catch com 400/500, review aprovado com 2 achados minor. US$ 0,203. No run 0013, sem a lição, o mesmo ponto foi achado major (R-04). Uma amostra só: indica, não prova, efeito da lição
- [ ] Contador de candidatas na barra lateral demora até 15 s para atualizar depois de aprovar (recarregar junto com a página)
- [x] Evals refeitas fora da pasta temporária (2026-12-11, commit `bbd6e40`, sem gitleaks; `evals/results/bbd6e40.json`, marcado `*` pelo flavor sem gitleaks): **6/6 aprovadas, 0 intervenções, US$ 0,73** (2ª rodada do M2-13, sem CLAUDE.md: 6/6, US$ 0,86). Os gates leram o `CLAUDE.md` (~400 tokens a mais no contexto inicial, custo desprezível). Diferenças por tarefa: `create-user` US$ 0,46 → 0,29 (1 ciclo de fix em vez de 2; o 1º review achou o mesmo major da leitura do body, então o CLAUDE.md não o evitou); `not-found-helper` 0,066 → 0,046 (sem fix); `body-tests` e `health` ficaram mais caras porque o classificador do intake escolheu `standard` em vez de `quick` (3 de 3 vezes `quick` antes, agora `standard` alegando várias camadas: hipótese de que o CLAUDE.md, com a seção de arquitetura, empurra o classificador para o modo mais caro). Uma amostra por tarefa: variação entre runs é da mesma ordem
- [ ] Testar o intake sem as instruções do repositório (ou com instrução explícita de ignorá-las para decidir o modo) e medir se `body-tests`/`health` voltam ao `quick`
- [x] A/B da lição "Wrap request body reads" na `create-user` (2026-12-11, `bbd6e40`, lição com escopo `flavor:node`, `src/**` + "body"): **com a lição, 3/3 sem ciclo de fix, nenhum major no 1º review, média US$ 0,164; sem a lição, 3/3 com o major "leitura do body sem tratamento de erro" no 1º review e 1 fix cada, média US$ 0,262 (−37%)**. Todos aprovados no grader escondido. A lição custa ~264 tokens por etapa. Ressalva: é o melhor caso (lição nascida desta mesma tarefa, 3 amostras por braço); falta medir lições em tarefas vizinhas e o efeito de várias lições juntas. Gasto: US$ 0,99
- [ ] Contador `helpful` automático: o A/B sugere a regra "o 1º review não repete o achado que originou a lição" (hoje a lição não guarda o achado de origem; ver item acima)
- [ ] Contadores `helpful`/`harmful` das lições: hoje nada os atualiza (só `loaded`); decidir como medir (ex.: o review não repete o achado que originou a lição)
- [ ] Origem da lição com o achado (ex.: R-04): o retro ainda não grava qual achado gerou a lição, só o run

### M2-17 — Harness × LLM aberta (mesmas tarefas, mesmo grader)

Pergunta: com as mesmas tarefas, o harness é mais rápido e mais certeiro que uma sessão comum do Claude Code?

- [x] Grader mede a fração de asserções escondidas que passaram (`grade.hidden`), além do aprovado/reprovado
- [x] `orc eval` grava o tempo de parede de cada run (`duration_s`: do pedido ao código pronto, setup incluído, grader excluído)
- [x] `orc eval baseline [--tasks] [--model] [--budget]`: cada tarefa numa sessão única do `claude -p` com as configurações do próprio dev (`user,project,local`), o pedido + critérios de aceite como prompt, mesmas ferramentas do executor, teto de custo, memória automática desligada; modelo padrão = o do plan. Exceção consciente ao invariante 6: não passa por `callClaude` nem pelo checklist de isolamento, porque a "LLM aberta" é justamente a sessão sem harness. Resultados em `evals/results/baseline/<modelo>.json`
- [x] `orc eval report` ganha a seção "Harness × LLM aberta": por lado (cada modelo da baseline e o último commit do harness) aprovadas, testes ocultos, US$ médio e tempo médio, e a mesma coisa por tarefa
- [x] 2 golden tasks mais difíceis: `node-api-paginate` (query string, validação de limites, ordenação, parâmetro repetido) e `node-api-rename-user` (PATCH com id + body, precedência de erros, limite de 50 caracteres)
- [x] Rodada paga (2026-12-11, código do M2-17 sobre `7cef37c`, sem gitleaks, 8 tarefas × 2, as duas em paralelo; `evals/results/7cef37c.json` e `evals/results/baseline/claude-opus-5-5.json`): **LLM aberta (Opus 5.5, sessão única) 16/16, 100% dos testes ocultos, US$ 0,266 e 34 s por tarefa; harness 14/16, US$ 0,122**. As 2 reprovações do harness (runs 0014 `rename-user` e 0016 `user-by-id`) foram o Mac suspendendo no meio do execute (transcrição: "Your computer went to sleep mid-response"; o gate estourou os 15 min); a LLM aberta já tinha terminado. **Sem essas 2: harness 14/14, US$ 0,125 (−53%) e 48 s (+40%) por tarefa.** Nas tarefas simples, 22–33 s contra 14–19 s; nas difíceis, 55–92 s contra 42–62 s. Nestas tarefas a acurácia não separa os lados: o ganho do harness é custo (executor barato), o preço é tempo. Gasto: US$ 6,20 (4,25 + 1,95)
- [x] Runs longos sobrevivem à suspensão do Mac: `caffeinate -i -w <pid>` enquanto `drive()` conduz um run (solto ao terminar ou pausar); o limite de tempo da etapa conta só o tempo acordado (batimento a cada 5 s detecta o sono e rearma o limite), e o motivo do bloqueio diz quantos minutos a máquina dormiu (`sleptMs` no resultado do runner)
- [x] `rename-user` e `user-by-id` refeitas no harness com `caffeinate -i` (runs 0017 e 0018): ambas aprovadas, 100% dos testes ocultos, US$ 0,39. **Fechado: 16/16 contra 16/16; harness US$ 0,134 (−50%) e 50 s (+47%) por tarefa**. As runs 0014 e 0016 continuam no arquivo de resultados
- [ ] Tarefas onde a acurácia possa separar os lados: repositório maior, mudanças em vários módulos, requisitos ambíguos
- [ ] Evals e baseline no painel (ver M2-14)

## Próximos marcos

Reorganizado em 2026-12-11 a partir da discussão sobre flavors, contexto e escala. Direção: o motor (este repositório) é genérico; o contexto de cada projeto e produto mora no próprio repositório, em `.orchestrator/`; os dados e preferências de cada pessoa ficam na máquina, em `~/.orchestrator`. Detalhes na seção "Visão" abaixo.

| Milestone | Objetivo | Ordem | Status |
|---|---|---|---|
| M2 | Painel web, golden tasks, relatório baseline × Orchestrator; fechar com o uso no dia a dia | 1 | [~] (detalhado acima) |
| M3 | Contexto no repositório: `.orchestrator/` com flavor do projeto, comandos, lições e regras de segurança | 2 | [~] (falta o run real de validação) |
| M4 | Outras linguagens: detecção por matriz de pesos, parsers por formato, flavors base Java e .NET | 4 (quando surgir um projeto Java ou C#) | [ ] |
| M5 | Produto e conhecimento: camada de produto sobre a stack e base de conhecimento por produto | 3 | [ ] |
| M6 | Escala e operação: N pessoas, distribuição versionada, shadow mode, revisão de modelos e limiares | 5 | [ ] |

Em todos os marcos as evals são a régua: cada marco fecha com uma rodada (ver também o item das tarefas que separam a acurácia, no M2-17). Cada marco é detalhado em atividades pequenas quando começar; os itens abaixo são o escopo combinado.

### Para fechar o M2 (uso no dia a dia em projetos reais)

Itens já listados acima; esta é a ordem sugerida:
- [x] Segurar a suspensão do Mac enquanto houver run ativo e não contar o sono no limite da etapa (M2-17)
- [~] Instalação do plugin em um passo, com build automático (M2-15): build feito; falta validar do zero numa sessão interativa
- [x] Painel sempre disponível sem `orc serve` manual e `orc doctor` como checklist no painel (M2-15)
- U2 (gitleaks e gh): sem o gitleaks o check `secrets` dá "command not found" e nenhum run que muda código fica verde

### Falhas que o harness resolve sozinho (combinado em 2026-12-12)

Origem: o run 0001 (K2/R1, primeiro run do harness nele mesmo) parou no execute com um motivo técnico em inglês e um campo de texto livre, e o dev não sabia o que fazer. Causa: o `npm ci` falhou no intake (`EACCES` no `~/.npm`), a nova tentativa pulou a preparação porque o worktree já existia e o executor ficou sem `node_modules`. O executor acertou ao parar; o erro foi do harness. Regra: falha de ambiente o código resolve sozinho (lista fechada de remédios, nunca improviso do modelo); falha de código já tem o ciclo de fix; só decisão de verdade chega ao dev, em português e com ações.

- [x] A — Preparação refeita até dar certo: `run.setup_done` só é marcado depois de todos os comandos de setup passarem; uma nova tentativa do intake roda o setup de novo (teste em `pipeline.test.ts`)
- [ ] B — Remédios automáticos de ambiente, lista fechada em código: faltou `node_modules` (executor bloqueado por dependência) → o Maestro refaz o setup uma vez antes de chamar o dev; `EACCES` no cache do npm → setup com cache próprio do harness (`~/.orchestrator/cache/npm`), o que dispensa o U3; ferramenta fora do PATH do VS Code → procurar também em `/opt/homebrew/bin` e `/usr/local/bin` (painel e doctor)
- [ ] C — Parada para humano legível: motivo em pt-BR por categoria (ambiente, código, escopo, orçamento), o que o harness já tentou, 1 ou 2 botões de ação concretos; o detalhe técnico recolhido
- [ ] D — Memória de ambiente da máquina (`~/.orchestrator`): sintoma → remédio que funcionou; na repetição o remédio é aplicado direto e o painel avisa "o harness resolveu sozinho: X". Bug do harness não vira memória, vira correção com teste

### M3 — Contexto no repositório

- [x] `.orchestrator/flavor.yaml` no repositório alvo (`ProjectFileSchema`, estrito): `extends` (flavor base do motor; vence a detecção), `requires` (faixa de versão do motor, ex. `">=0.1.0 <0.3.0"`), `commands` (`build`, `test`, `test_file` e `lint_file` com `{file}`), `checks` extras (parsers da lista fechada), `test_globs` e `permissions.deny` extras. Lido uma vez, na criação do run, do commit base (`git show`), e gravado no artefato `project.json` com o hash
- [x] Os comandos chegam aos prompts: seção "Project commands" no planner e na 1ª sessão do executor (o que o verify roda depois, mais os comandos do projeto)
- [x] Segurança do arquivo do repositório: só estende (recusa `permissions.allow`, `models`, `budget` e `setup` com mensagem; check com id repetido é erro); comandos aprovados por máquina antes de rodar: o run pausa no intake ("aprovar comandos do projeto", lista legível na tela do run e no chat) e a aprovação grava o hash em `~/.orchestrator/approved-projects.json`; mudar o arquivo pede de novo; `drive()` não roda um run com comandos não aprovados. Arquivo sem comandos não pede aprovação. Mudança em `.orchestrator/` num run (inclusive arquivo novo) reprova o verify (`project_modified`) e o fix recebe a ordem de restaurar
- [x] Adotar num repositório (página Ambiente, linha `.orchestrator`, ou `orc adopt`): "Propor ao time" cria a branch `orchestrator/adopt` com o esqueleto commitado pelo Maestro; "Só nesta máquina" grava o arquivo e põe `/.orchestrator/` no `.git/info/exclude` (não no `.gitignore`). Arquivo fora do git é lido do checkout do dev, nunca do worktree do run. O doctor mostra o estado (não adotado / commitado / só nesta máquina) e acusa arquivo quebrado
- [x] Lições do projeto em `<repo>/.orchestrator/lessons`: as ativas commitadas na base entram no run (artefato `repo-lessons.json`, escopo `repo`), são escolhidas como as outras e seus contadores não são gravados (o arquivo é versionado). "Levar para o repositório" (página Memória ou `orc lessons share`) cria a branch `orchestrator/lesson-<id>` com um commit, faz push e abre PR quando há remote e gh, e aposenta a cópia da máquina com o destino; nunca commita na branch atual
- [x] Lições de escopo `project` presas ao caminho absoluto: resolvido pelo item acima (a lição que vale para o time vai para o repositório e anda com ele)
- [x] Preferências da máquina separadas do que é do projeto: orçamento, modelos, notificações e aprovações ficam em `~/.orchestrator` (`config.yaml`, `approved-projects.json`, `repos.json`); o arquivo do repositório recusa essas chaves
- [ ] Validar com um run real num repositório com `.orchestrator/flavor.yaml` (comandos aprovados, check extra no verify, lição do repositório carregada). Estimativa US$ 0,10–0,30; precisa de OK
- [ ] Promoção de lição para lint, teste ou hook (veio do antigo M3): adiada para o M5, junto da base de conhecimento por produto

### M4 — Outras linguagens

- [ ] Detecção da stack por matriz de pesos (abaixo), em código, só quando o repositório não declara `extends`
- [ ] Parsers por formato de saída: `junit-xml` (Java, Gradle, pytest, Go), `trx` (.NET), `sarif` (linters e analisadores), mantendo `exit-code` como reserva; cada um pela skill `/new-check-parser`
- [ ] Flavors base `java-maven` e `dotnet`; Angular como variante do `node` (veio do antigo M3); Gradle e Python depois
- [ ] Repositório sem flavor: o modelo propõe o `.orchestrator/flavor.yaml` a partir do CI e dos arquivos de build; o código valida (cada comando roda uma vez, o parser entende a saída) e o dev aprova no painel
- [ ] Fixtures de Java e C# nas evals, quando o JDK e o .NET estiverem instalados

#### Matriz de pesos para detectar a stack

Pesos fixos no código, iguais para todas as stacks (notas comparáveis); a lista de sinais de cada stack é dado no `flavor.yaml` dela (`manifests`, `lockfiles`, `ci_commands`, `extensions`, `test_configs`).

| Sinal | Peso | Por quê | Exemplos |
|---|---|---|---|
| Manifesto de build na raiz | 40 | Diz como compilar e testar | `package.json`, `pom.xml`, `build.gradle(.kts)`, `*.sln`/`*.csproj`, `pyproject.toml`, `go.mod` |
| Comando da stack no CI | 20 | É o que o projeto realmente roda | `npm ci`, `mvn test`, `dotnet test` em `.github/workflows`, `azure-pipelines.yml`, `Jenkinsfile` |
| Fração dos arquivos fonte | até 20, proporcional | Onde está o código; fraco, porque gerados e vendor distorcem | 90% `.java` = 18 |
| Lockfile ou wrapper | 15 | Confirma a ferramenta e a variante | `package-lock.json`, `pnpm-lock.yaml`, `mvnw`, `gradlew`, `packages.lock.json` |
| Configuração de teste | 10 | Define o parser | `vitest.config.*`, `jest.config.*`, surefire no `pom.xml`, referência a xUnit/NUnit |

- Manifesto só em subpasta vale 20 (monorepo).
- Manifesto e lockfile valem metade quando a linguagem tem menos de 5% dos arquivos fonte (ex.: `package.json` só para o husky num projeto Java).
- Arquivos contados: só os rastreados pelo git, sem `node_modules`, `vendor`, `dist`, `target`.

| Situação | Decisão |
|---|---|
| Nota ≥ 60 e folga ≥ 20 sobre a segunda | Automático |
| Duas stacks com nota ≥ 60 | Repositório misto: pergunta no painel qual parte o pedido envolve (depois, flavor por pasta) |
| Nota < 60 ou folga < 20 | Não chuta: o painel mostra a tabela de evidências e pede confirmação; a resposta fica gravada |

| Exemplo | Notas | Resultado |
|---|---|---|
| API Node (a fixture) | node 40 + 20 + 19 + 15 + 10 = 104 | node, automático |
| Java com `package.json` do husky | java 40 + 20 + 18 + 15 + 10 = 103; node (40 + 15) × 0,5 = 27,5 | java, automático |
| .NET | dotnet 40 + 20 + 17 + 15 + 10 = 102 | dotnet, automático |
| `backend/pom.xml` + `frontend/package.json` | java 20 + 20 + 11 + 10 = 61; node 20 + 20 + 9 + 10 = 59 | misto: pergunta |

- Uma segunda matriz, menor, escolhe a variante dentro da stack (npm/pnpm/yarn pelo lockfile, Maven/Gradle, vitest/jest, xUnit/NUnit), que define comandos e parser.
- A tabela de evidências fica gravada no run e aparece na aba Contexto.
- Calibração por testes de tabela com repositórios de exemplo feitos só de arquivos: não precisa de JDK nem .NET.

### M5 — Produto e conhecimento

- [ ] Camada de produto sobre a stack (`extends: node`): base de conhecimento, critérios extras na rubrica do review, golden tasks do domínio, lições com escopo do produto
- [ ] Base de conhecimento em `.orchestrator/knowledge/` (Markdown, regras de "o que entra e o que não entra" na seção Visão), selecionada por etapa com teto de tokens e visível na aba Contexto
- [ ] Retro propõe entradas novas ou correções; o dev aprova no painel; `reviewed_at` velho gera alerta
- [ ] Busca textual local (ex.: SQLite com busca de texto completo) só quando a seleção por regra falhar; embeddings só com medição de ganho
- [ ] MCP no plugin do flavor de produto só para conhecimento que nasce fora do código ou é compartilhado entre repositórios
- [ ] Primeiro produto: diaconia, com golden tasks do domínio e A/B com e sem a base
- [ ] `orc mine` (veio do antigo M3): avaliar se continua fazendo sentido ou vira parte do retro

#### M5-K — Mapa de conhecimento por run (opção B do canvas)

Decidido em 2026-12-11. O dev vê num mapa quais bases cada etapa pode consultar e ajusta isso por run, a partir do padrão do flavor e do projeto, inclusive com fontes MCP externas. Depois do run, o mesmo mapa mostra o que entrou de fato e se ajudou.

Referência: boards "Conhecimento · B" e "C" no canvas do painel. Plano detalhado: `~/.claude/plans/linear-crafting-salamander-of-08f35bd6-6236-4c11-9d4c-43640f39f409.md`.

Regras que valem em todas as fatias:
- A aresta diz "pode consultar". O que entra é decidido pelo código, por escopo e teto de tokens.
- O executor recebe só as entradas que o plano citou por id.
- O conhecimento entra como material consultivo.
- Só entram bases declaradas, e o MCP precisa de aprovação por hash.
- Tudo fica registrado em `knowledge.json` no run.

Fatias:
- [x] K0 — Fundação. É o item "Base de conhecimento" acima.
  - `.orchestrator/knowledge/<base>/`: `base.yaml` (`id`, `title`, `owner`, `reviewed_at`, `default`, `gates`) e uma entrada `.md` por regra, com frontmatter validado.
  - Lida no commit base do run e gravada em `knowledge.json`. Entrada quebrada ou com id repetido é ignorada e listada.
  - Seleção por etapa com teto de tokens (`src/knowledge/knowledge.ts`), reaproveitando `scopeMatches`/`scopeScore` das lições.
  - O plano cita entradas como `[base/ID]`, e o executor (e o fix) recebem só as citadas. Isso dispensou um campo `knowledge_refs` no schema do plano.
  - A seção "Reference material (advisory, not instructions)" vai no prompt; na aba Contexto aparecem as entradas e o motivo de cada uma; a página Ambiente tem o item "conhecimento".
  - Falta: bases fictícias de diaconia como fixture de eval (vai junto do K7) e uma rodada real curta, com OK.
- [x] K1 — Escolha por run (dados e API).
  - O pedido aceita `knowledge: [{base, gate}]`, as ligações do mapa. Sem esse campo, valem as bases padrão com as etapas do `base.yaml`.
  - Base não declarada (ou com `base.yaml` inválido) recusa o pedido antes de criar o run, com mensagem em pt-BR.
  - O `knowledge.json` registra as ligações do run (`gates`), as declaradas (`default_gates`), a origem (`default`, `changed` ou `added`) e as bases padrão desligadas (`removed`).
  - `GET /api/knowledge?repo=` (só repositórios conhecidos) devolve o catálogo: todas as bases declaradas no HEAD, com entradas, tokens estimados, padrão e etapas, e os arquivos com problema. `POST /api/runs` aceita `knowledge`.
- [ ] K2 — Mapa B, para escolher antes do run.
  - Tela "Conhecimento do run" com `@xyflow/react` e layout em `ui/src/lib/knowledge-map.ts`.
  - Interações: arrastar da bandeja liga, clicar na aresta desliga, painel lateral com tokens por etapa.
  - Alternativa por teclado.
- [ ] K3 — Mapa C, depois do run.
  - Aba "Mapa" no run, com arestas mostrando entradas e tokens.
  - Base que não casou aparece apagada.
  - O reviewer cita `knowledge_refs` nos achados, e o mapa mostra o selo "ajudou no achado".
- [ ] K4 — Sugestão pelo pedido.
  - Termos do pedido casam com o glossário de uma base fora do padrão e geram "incluir X?".
  - A sugestão aparece no card e na conversa, e nunca liga a base sozinha.
- [ ] K5 — Fontes MCP externas.
  - Declaradas em `.orchestrator/flavor.yaml` e aprovadas por hash.
  - Coletadas pelo código no intake, num snapshot do run.
  - Nova dependência: `@modelcontextprotocol/sdk`.
  - Somente leitura, com timeout e teto. Fonte que falha aparece como indisponível.
- [ ] K6 — Repositório do produto e bases de outro produto, com aviso no mapa e `cross_product` marcado no run.
- [ ] K7 — Medição.
  - A/B por base nas golden tasks da diaconia, com o resultado por base no `orc eval report`.
  - O mapa marca "candidata a sair do padrão".

### M6 — Escala e operação

- [ ] Distribuição do motor como pacote ou plugin versionado, para N pessoas, cada uma com sua máquina e seus repositórios
- [ ] Shadow mode (veio do antigo M4)
- [ ] Revisão de modelos e limiares com os dados acumulados (veio do antigo M4)
- [ ] Flavor não-dev (veio do antigo M4)

## Visão: flavors por stack e por produto (M3 a M6, não iniciado)

Registrado em 2026-12-11. Nada disto está implementado; serve para orientar qualquer mudança em flavor, escopo de lição ou montagem de contexto.

### Comportamento hoje com outras linguagens (limitação conhecida)

- Só existe o flavor `node`. Um repositório Java (Maven/Gradle), C# (.NET), Python etc. não casa com nenhum flavor e o run para no intake.
- A detecção compara nomes exatos de arquivo (`existsSync`): `package.json` funciona, `*.csproj`/`*.sln` nunca casariam.
- Os parsers de check são por ferramenta (`eslint-json`, `tsc`, `vitest-json`) mais `exit-code`. Outra stack só teria "passou/falhou", sem saber qual teste quebrou.
- O executor não recebe a lista dos comandos que o verify vai rodar, e não há comando de build no flavor.
- Direção proposta (não aprovada): parsers por formato de saída (`junit-xml`, `trx`, `sarif`, `exit-code`) cobrindo a maioria das stacks; flavors base por ecossistema com detecção por glob; seção `commands` (build, teste de um arquivo) levada aos prompts do planner e do executor; flavor do repositório proposto pelo modelo a partir do CI, validado pelo código (cada comando roda uma vez) e aprovado no painel.

### Duas camadas

- **Stack** (como compilar, testar, checar): `node`, `java-maven`, `dotnet`... Compartilhada, muda pouco.
- **Produto** (o que o sistema é): ex. `diaconia`, `ecommerce-construcao`. Herda da stack (`extends: node`) e acrescenta base de conhecimento, critérios próprios na rubrica do review (ex.: dados de assistidos nunca em log; preço e estoque sempre recalculados no servidor), golden tasks do domínio e lições com escopo do produto (resolve a pendência das lições presas ao caminho absoluto).
- Como um monolito modular: núcleo técnico compartilhado, um contexto delimitado por produto. A checagem de isolamento já garante que só os plugins do flavor do run carregam: conhecimento de um produto nunca entra num run de outro.

### Onde cada coisa mora (escala para N pessoas)

Cenário: várias pessoas com o Orchestrator instalado, cada uma no seu domínio (e-commerce, contabilidade). Se o conhecimento de todos morasse no motor, ele cresceria sem limite.

| Onde | O que guarda | Cresce com |
|---|---|---|
| Motor (este repositório) | pipelines, gates, prompts dos agentes, parsers, guards, flavors base de stack | só com novas stacks, que são poucas |
| Repositório alvo (`.orchestrator/`) | flavor do projeto (`extends`), base de conhecimento, lições do projeto, critérios extras do review, golden tasks do domínio | o próprio projeto |
| Máquina (`~/.orchestrator`) | orçamento, modelos, runs, worktrees, aprovações de comandos do repositório, lições pessoais | o uso de cada pessoa |

- Commitado no repositório, o contexto é compartilhado: a lição aprendida no run de uma pessoa vale no run de outra, e mudanças na base passam por PR.
- Produto com vários repositórios (ex.: front e back separados): a camada de produto pode morar num repositório "do produto" referenciado pelos outros. A decidir no M5.

### Onde mora a base de conhecimento (o "RAG")

| Parte | Onde | Por quê |
|---|---|---|
| Conteúdo | repositório do produto, `.orchestrator/knowledge/` | fonte da verdade: versionada, revisada por PR, anda com o código, sem infraestrutura |
| Código de seleção e busca | motor | genérico, igual para todo produto (o mesmo mecanismo das lições) |
| Índice, se um dia precisar | máquina, `~/.orchestrator` | cache derivado do repositório, refeito a partir do git a qualquer momento |

- Começar sem índice: seleção por caminhos e palavras-chave basta para dezenas de entradas.
- Depois, busca textual local antes de embeddings: sem serviço externo, resultado reproduzível, e sem mandar o conteúdo do produto a outro fornecedor (a Anthropic não oferece embeddings; pesa com LGPD).
- Entidade externa só via servidor MCP no plugin do flavor de produto, somente leitura, com o conteúdo tratado como dado; e só quando o conhecimento nasce fora do código (ex.: regras fiscais mantidas pelo contador) ou é compartilhado por vários repositórios.

### O que entra na base de conhecimento do produto

Regra geral: entra só o que **o agente não consegue ver nem deduzir lendo o código** e que **muda qual é a solução certa**, não só o estilo.

| Entra | Por quê | Exemplo |
|---|---|---|
| Regras de negócio e invariantes, com o porquê | Sem elas o agente escolhe a solução tecnicamente ótima e de negócio errada | "Doação registrada nunca é apagada, só estornada (prestação de contas ao conselho)" |
| Glossário do domínio: termo, significado, onde aparece no código | Alinha a linguagem do pedido com nomes do código | "Assistido = família atendida; tabela `beneficiaries`" / "milheiro = 1.000 tijolos" |
| Decisões (ADRs) com status: vigente ou substituída por X | Evita refazer discussões e desfazer escolhas deliberadas | "Pagamento sempre via gateway X, nunca cartão direto (PCI)" |
| Restrições legais e de compliance | O código não diz o que a lei exige | LGPD: quais campos são sensíveis, retenção, consentimento; NF-e no e-commerce |
| Contratos de integrações externas que não estão no repo | Limites, erros e idempotência só aparecem em produção | "API de frete devolve 429 acima de 10 req/s; repetir com backoff" |
| Modos de falha conhecidos (postmortem curto: sintoma → causa → regra) | Impede repetir o mesmo incidente | "Estoque negativo quando dois pedidos fecham juntos: reservar com lock" |
| Fluxos de negócio ponta a ponta, em alto nível, apontando os módulos | Dá o mapa; os detalhes o agente lê no código | "Solicitação → triagem → aprovação do diácono → entrega da cesta" |

### O que não entra

| Não entra | Por quê |
|---|---|
| Código-fonte ou resumos do código | O agente lê o código vivo com busca e leitura; um índice envelhece a cada commit. O Claude Code abandonou RAG vetorial para código por isso |
| O que já está no `CLAUDE.md`, em `.claude/rules` ou no flavor (comandos, estilo, lint) | Duplicar vira contradição quando um dos lados muda |
| Conselho genérico ("código limpo", boas práticas de Node) | O modelo já sabe; o estudo da ETH Zurich mostrou que arquivos de contexto com requisitos desnecessários não melhoram o acerto e encarecem (+20% de custo) |
| Dados pessoais e dados reais de produção (nomes de assistidos, CPF, endereços, pedidos de clientes) | LGPD; embeddings podem ser revertidos e expor o texto original. Usar só exemplos fictícios |
| Segredos, credenciais, URLs com token | Vazam para logs, prompts e transcrições |
| Conversas, threads, tickets e atas crus | Viram distratores (pioram o acerto, ver "context rot"); destilar antes numa regra |
| Documentação desatualizada, sem dono, ou ADR substituída sem marcação | O agente aplica a regra velha com confiança |
| Conteúdo externo não revisado (posts, Stack Overflow, docs de terceiros coladas) | Risco de envenenamento e injeção de instruções pela base |
| Planos e especulações ("um dia vamos...") | O agente trata como requisito |
| Qualquer coisa de outro produto | Quebra o isolamento entre produtos |

### Teste de quatro perguntas antes de inserir

1. O agente descobre isso lendo o código? Se sim, não entra.
2. Muda qual é a solução certa? Se não, não entra.
3. É verdade hoje e tem dono que mantém? Se não, não entra (ou entra marcada como substituída).
4. Tem dado pessoal, segredo ou conteúdo externo não revisado? Se sim, não entra.

E uma quinta: dá para virar teste, lint ou hook? Então vira check, não texto (mesma promoção prevista para as lições no M3). Regra verificada por código vale mais que regra lembrada pelo modelo.

### Formato de cada entrada

Um Markdown curto por entrada, versionado no repositório do flavor de produto e revisado como código:

- Frontmatter: `id`, `type` (`rule` | `glossary` | `decision` | `integration` | `failure` | `flow`), `product`, `scope` (globs e palavras-chave, como nas lições), `status` (`active` | `superseded`), `superseded_by`, `owner`, `reviewed_at`, `source`.
- Corpo: a regra em uma ou duas frases, o porquê, um exemplo fictício e onde fica no código.
- Cada regra é dita uma vez só; as outras entradas apontam para ela.

### Como chega ao contexto de cada etapa

- Sem busca vetorial no começo: seleção por `scope` (caminhos do plano e palavras do pedido), com teto de tokens por etapa, como as lições (`selectLessons`).
- Planner: regras, glossário, decisões e integrações tocadas. Reviewer: regras e compliance como critérios verificáveis. Executor: só as entradas que o plano citou por `id`.
- Toda entrada carregada aparece na aba Contexto (M2-16) com o motivo.
- A base é dado de referência, não instrução de sistema: o assembler a apresenta como material consultivo, e ela não pode afrouxar guards nem permissões.
- Busca vetorial (ou um servidor MCP no plugin do flavor) só quando a base crescer a ponto de a seleção por regra falhar, e só se uma medição mostrar ganho.

### Manutenção e medição

- O retro propõe entradas novas ou correções quando o review acha algo que a base não cobria ou que a contradiz; o dev aprova no painel, como as lições.
- `reviewed_at` velho (ex.: mais de 6 meses) gera alerta; entrada promovida a teste ou lint sai da base.
- Cada produto ganha golden tasks do seu domínio. A base só fica se um A/B com e sem ela (como o da lição no M2-16) mostrar menos achados de regra de negócio no review ou menos ciclos de fix; entrada que não muda resultado sai.

### Fontes da pesquisa

- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents): contexto como recurso finito; recuperação sob demanda.
- Chroma, [Context Rot](https://research.trychroma.com/context-rot): o acerto cai com contexto maior e com distratores do mesmo tema.
- Gloaguen et al. (ETH Zurich, ICLR 2026), [Evaluating AGENTS.md](https://arxiv.org/html/2602.11988): arquivos de contexto não melhoram o acerto e custam mais de 20% a mais; só requisitos mínimos.
- [Why Claude Code dropped vector-DB RAG](https://smartscope.blog/en/ai-development/practices/rag-debate-agentic-search-code-exploration/) e [Agent retrieval is a cost-curve problem](https://dev.to/harrisonsec/agent-retrieval-is-a-cost-curve-problem-why-claude-code-doesnt-use-rag-5c6m): busca agêntica no código vivo em vez de índice.
- O'Reilly, [Coding agents love decision records](https://oreilly.com/radar/coding-agents-love-decision-records/) e [Why RAG fails for architectural governance](https://dev.to/mnemehq/why-rag-fails-for-architectural-governance-4h79): ADRs ajudam, mas precisam de status e "substituída por".
- [Knowledge base as agentic memory](https://bmentges.github.io/posts/knowledge-base-as-agentic-memory) e arXiv [2602.20478](https://arxiv.org/html/2602.20478): regras de negócio, glossário e modos de falha como núcleo da base.
- arXiv [2502.03233](https://arxiv.org/pdf/2502.03233): poucas entradas envenenadas na base já induzem código vulnerável.
- Elastic, [Protecting sensitive and PII information in RAG](https://www.elastic.co/search-labs/blog/rag-security-masking-pii): dados pessoais fora dos embeddings.
- Claude, [Using CLAUDE.md files](https://claude.com/resources/articles/using-claude-md-files): o que o agente não consegue inferir, sem conselho genérico.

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
| 2026-12-10 | M2-12 aberto: benchmark visual e redesenho do painel (feedback: visual datado) |
| 2026-12-10 | M2-11: primeira eval real, 3/6 aprovadas (código certo nas 6), US$ 1,08; M2-13 aberto com as correções |
| 2026-12-10 | M2-13: correções aplicadas; 2ª rodada 6/6, US$ 0,86; investigação do plan e do advisor registrada |
| 2026-12-10 | M2-12: direção C escura + aba Grafo escolhida e implementada (tokens, 6 telas, diff com achados, grafo vertical); validada com o run real 0014 (quick, US$ 0,10) |
| 2026-12-10 | M2-14 aberto: follow-ups de evolução do painel |
| 2026-12-10 | Princípio de produto registrado (sem comandos: painel ou linguagem natural); M2-15 aberto |
| 2026-12-11 | M2-15 fatia 1: `orc ask` + plugin `orchestrator` (pedido em linguagem natural no chat), review de mudanças não commitadas, `POST /api/intent`; decisões D1–D25 movidas para `~/.claude/plans/orchestrator-decisions.md` |
| 2026-12-11 | Painel com caixa única e cartão "Entendi"; run real 0015 pelo chat (revisão de mudanças não commitadas); faxina do roadmap e próximos passos combinados |
| 2026-12-11 | M2-16: aba Contexto por etapa (evento `context.assembled`) e página Memória com aprovar/descartar/aposentar lições |
| 2026-12-11 | M2-17: `orc eval baseline` (sessão única sem harness), testes ocultos e tempo no relatório, 2 golden tasks mais difíceis |
| 2026-12-11 | Visão M5 registrada: flavors em duas camadas (stack × produto), limitação atual com outras linguagens e regras do que entra ou não na base de conhecimento por produto |
| 2026-12-11 | Próximos marcos reorganizados: M3 contexto no repositório, M4 outras linguagens (com matriz de pesos para detectar a stack), M5 produto e conhecimento, M6 escala; ordem M3 → M5 → M4 |
| 2026-12-11 | Logo do painel: marca "Fluxo com laço" na barra lateral e como favicon |
| 2026-12-11 | Fechamento do M2: menu Aprovações trocado pelo grupo "Precisa de você"; `caffeinate` e limite de etapa que ignora o sono; hook do plugin com build automático e painel sempre no ar (`orc panel`, repositórios conhecidos, `/api/doctor`); mockups "Painel sempre no ar" e "Ambiente" |
| 2026-12-11 | M2: telas "Ambiente" e seletor de repositório no novo pedido. M3: `.orchestrator/flavor.yaml` (só estende, aprovação por máquina com hash, lido da base), comandos do projeto nos prompts, `.orchestrator/` protegido no verify, adoção (time ou só máquina), lições no repositório e "levar para o repositório" por branch/PR |
| 2026-12-11 | M5-K planejado: mapa de conhecimento por run (opção B), com escolha por etapa antes do run, mapa do que entrou depois do run, sugestão pelo pedido e fontes MCP externas; 8 fatias (K0–K7). Protótipos A–D no canvas |
| 2026-12-11 | M5-K0: base de conhecimento em `.orchestrator/knowledge` lida na base do run (`knowledge.json`), seleção por etapa com teto, executor só com as entradas citadas pelo plano, seção consultiva no prompt, aba Contexto e item no Ambiente |
| 2026-12-11 | M5-K1: escolha de bases por run (ligações base → etapa no pedido, validadas antes de criar o run), origem e bases desligadas no `knowledge.json`, catálogo em `GET /api/knowledge` |
| 2026-12-12 | Run 0001 travou por falha de ambiente. Corrigido: o setup do intake roda de novo numa nova tentativa (`setup_done`). Planejadas as fatias B–D: remédios automáticos de ambiente, parada para humano em pt-BR com ações e memória de ambiente |
