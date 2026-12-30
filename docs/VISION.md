# Visão e desenho de longo prazo

O trabalho a fazer está nas issues e milestones do GitHub (`camargoprojects/harness`). Este arquivo guarda o desenho que orienta essas issues. As decisões D1–D25 e o porquê de cada uma estão em `~/.claude/plans/orchestrator-decisions.md`.

## O harness como cérebro

Aprovado em 2026-12-12. A maior parte ainda não está implementada: o trabalho está nos milestones C1 a C4 (épico #55). Onde uma seção mais abaixo divergir desta, vale esta.

O dev trabalha em dois lugares só: o chat do Claude Code aberto no repositório do harness e o painel. O harness interpreta qualquer pedido, como o Claude Code faz, e manda as ordens para os repositórios alvo. O modelo junta o desenho de fluxo do dev com o kiln, o harness que o dev usa no trabalho: três zonas separadas, a base de conhecimento nunca no repositório alvo e o arquivo de instruções do agente em cinco blocos.

### Três lugares

| Lugar | O que guarda |
|---|---|
| A. Repositório do harness (privado, o cérebro) | Motor, painel, pipelines, agentes, skills do cockpit, regras de review e docs. Mais as pastas `flavors/` e `products/`, abaixo. |
| B. Máquina (`~/.orchestrator`) | `config.yaml` (orçamento, modelos); `repos.yaml` (remoto, caminho local e apelidos); aprovações de comandos; runs, eventos e worktrees; lições candidatas e lições "só desta máquina"; o índice, quando existir. |
| C. Repositório alvo | Só o `.orchestrator/flavor.yaml` commitado: stack via `extends`, comandos, checks extras, globs protegidos e denies. Nada de base, lição, run ou produto: quem sabe a que produto o repositório pertence é o harness. |

Pastas do lugar A:

- `flavors/<stack>/`: comandos, rubrica, base de conhecimento e lições da stack.
- `products/<produto>/`:
  - `product.yaml`, com nome, apelidos e repositórios pelo remoto;
  - `knowledge/`, a base do produto;
  - critérios extras da rubrica;
  - golden tasks do domínio;
  - `lessons/`.
- `products/harness/`: o próprio harness tratado como produto, com as decisões D1–D25 como ADRs.

### Cockpit: uma entrada para qualquer pedido

- Duas entradas com as mesmas regras: o chat do Claude Code no repositório do harness e uma conversa no painel. As duas usam a mesma skill e o mesmo bloco de orquestração do `CLAUDE.md`; no painel, o cockpit roda pelo runner, com orçamento por mensagem.
- Pedir algo ao harness funciona como pedir a um bom engenheiro do time. Ele entende o que o dev quer decidir, busca a informação onde ela estiver (código, GitHub, git, documentos, runs anteriores), responde no formato que o assunto pede, mostra no que se baseou, diz o que não conseguiu ver e deixa a conversa continuar.
- **Investigar é livre; agir passa pelo dev.** Não há lista de tipos de pedido aceitos: um plano, uma prioridade, uma comparação ou um diagnóstico são respondidos na própria conversa, sobre qualquer assunto do projeto. O plano com subtarefas é interno ao run, para quando o código vai mudar.
- **O harness centraliza a execução.** O que o dev pede para fazer, a conversa do painel faz: commit, push, issue, comando, arquivo, página da internet. Ela tem o terminal, os arquivos e a rede da máquina, sem lista do que pode. Cada comando, mudança de arquivo ou página aparece na tela exatamente como vai rodar e só roda se o dev permitir, um a um ou tudo até a resposta terminar. O que sai da máquina ou não tem volta (push, publicação, exclusão) pergunta sempre.
- **O run é para mudança que merece plano, testes e review** (uma feature, uma issue inteira). Um ajuste pequeno, pedido na conversa, é feito direto na cópia de trabalho do dev.
- Quem interpreta o pedido é o modelo, não uma regex. O modelo propõe; o código confere. A permissão também é do código: a sessão para e pergunta ao painel que a iniciou, que só responde com o clique do dev.
- No chat do Claude Code quem pede a permissão é o próprio Claude Code, e um hook PreToolUse bloqueia a edição de arquivos nos outros repositórios registrados. Dentro de um run, quem commita é o Maestro.
- Toda pergunta ao dev, do cockpit ou de um run parado, vem com 2 ou 3 opções em botão; o texto livre fica recolhido.

Exemplos do que acontece, sem ser uma lista fechada:

| Pedido | Exemplo | O que acontece | Gasta |
|---|---|---|---|
| Executar | "mude o endpoint de cadastro no repo da diaconia node"; "faça a issue 12 do diaconia node" | Resolve o repositório, mostra o resumo com os botões Executar / Só planejar e roda `feature` ou `plan-only` | Run, com orçamento |
| Revisar | "revise a branch X do diaconia angular" | Resolve o repositório e o alvo e roda `review-only` | Run |
| Qualquer outro | "monta um plano para lançar a v1"; "o que fazer primeiro esta semana?"; "como funciona o cadastro no diaconia node?"; "por que o último run falhou?" | Investiga nas fontes de que o pedido depende e responde na conversa, com as fontes à vista | Só a conversa |
| Pouco claro | "dá uma olhada no cadastro do diaconia node" | Segue a leitura mais provável, diz qual foi e oferece as outras em até 3 botões | Só a conversa |

O código confere quatro coisas antes de um run: o repositório está registrado, há evidência dele (abaixo), o pipeline é válido e há orçamento. Nenhum run começa sem a confirmação do dev.

### Repositório alvo: só com evidência

- O repositório só é considerado claro com evidência que o código confere:
  - o nome ou um apelido do repositório aparece no pedido;
  - o pedido traz um caminho, um link ou o remoto;
  - é continuação: o pedido foi feito na tela de um run ou cita um run do mesmo repositório.
- Sem evidência, o harness pergunta "Em qual repositório devo fazer essa alteração?", com botões (o provável primeiro) e "Outro". Se o pedido cita um produto com dois repositórios ("o repo da diaconia"), os botões são esses dois.
- O harness nunca escolhe sozinho, e não há repositório padrão.
- Os apelidos são cadastrados pelo dev: com o apelido "angular", "o cadastro do Angular" passa a ser claro.
- "Outro" recebe um caminho ou um link do GitHub: o harness registra o repositório e clona se precisar. Sem `.orchestrator/flavor.yaml`, o setup propõe o arquivo e o dev aprova.

### Bases de conhecimento (o RAG)

- O que entra, o que não entra, o teste das quatro perguntas e o formato das entradas continuam como nas seções abaixo.
- **Lugar:** no harness, `flavors/<stack>/knowledge/` (da stack, pouca coisa) e `products/<produto>/knowledge/` (do produto, o principal). Nada no repositório alvo.
- **Versão:** as bases são lidas no commit do harness, que o run já grava em `harness_sha`. Esse commit é a versão da base: sem lock nem cache.
- **Isolamento:** um run recebe só a base da sua stack e a do seu produto. O código calcula isso e grava em `knowledge.json`; o mapa de conhecimento do painel (#22 a #24) mostra e ajusta.
- **Busca:** no começo, sem índice: seleção por escopo nos runs, e o cockpit procura nos arquivos para responder perguntas. Um índice SQLite FTS5 em `~/.orchestrator`, isolado por produto, só entra se a seleção falhar (#32).
- **Manutenção:** o retro propõe entradas ou correções, a candidata fica na máquina, o dev aprova por botão no painel e a aprovação vira PR no harness.

### Lições

A lição candidata fica na máquina. No painel, o dev escolhe com um botão onde ela vale:

| Vale para | Exemplo | Vai para |
|---|---|---|
| A stack (todos os repositórios Node) | "vitest 5 só grava o JSON com `--outputFile`" | `flavors/node/lessons/`, por PR no harness |
| O produto (todos os repositórios da Diaconia) | "doação nunca é apagada, só estornada" | `products/diaconia/lessons/`, por PR no harness |
| Um repositório só | "no diaconia-node, o teste de integração precisa do banco local" | `products/diaconia/lessons/` com `repo: <remoto>`, por PR no harness |
| Só esta máquina | "o `~/.npm` daqui tem pastas do root" | `~/.orchestrator/lessons/` |

- A lição nunca vai para o repositório alvo.
- O repositório é identificado pelo remoto, não pelo caminho absoluto: a mesma lição vale em qualquer clone.
- Lição que pode virar check vira check. Lição de produto que se prova estável pode virar entrada da base (tipo `failure`).

### Issues

- As issues de um repositório alvo moram nele: o `Closes #n` funciona nativamente, e o cockpit as lê com o `gh`.
- As issues do harness tratam só do harness.

### Vários usuários

- Cada pessoa ou time mantém os seus produtos na sua cópia do harness, como o kiln é o harness de uma empresa.
- A máquina é de cada pessoa, junto com o login do `gh` e a assinatura do Claude.
- O `.orchestrator/flavor.yaml` é do time do repositório alvo.
- Usuário novo: clona o harness, abre o Claude Code nele e cadastra os repositórios pelo "Outro".

### Do kiln, o que não adotamos agora

| Do kiln | Por que não, por enquanto |
|---|---|
| Pacotes da base com assinatura, publicados em Releases | Não há conteúdo fora do harness: o commit do harness já é a versão |
| Arquivo de lock no repositório alvo | O run grava o commit do harness em `harness_sha` |
| Pasta de runs dentro do repositório alvo | Runs ficam na máquina, porque o cockpit vê todos os repositórios |

## Flavors por stack e por produto

Registrado em 2026-12-11 e ajustado em 2026-12-12 ao modelo da seção anterior. Serve para orientar qualquer mudança em flavor, escopo de lição ou montagem de contexto.

### Comportamento hoje com outras linguagens (limitação conhecida)

- Só existe o flavor `node`. Um repositório Java (Maven/Gradle), C# (.NET), Python etc. não casa com nenhum flavor e o run para no intake.
- A detecção compara nomes exatos de arquivo (`existsSync`): `package.json` funciona, `*.csproj`/`*.sln` nunca casariam.
- Os parsers de check são por ferramenta (`eslint-json`, `tsc`, `vitest-json`) mais `exit-code`. Outra stack só teria "passou/falhou", sem saber qual teste quebrou.
- O executor não recebe a lista dos comandos que o verify vai rodar, e não há comando de build no flavor.
- Direção proposta (não aprovada): parsers por formato de saída (`junit-xml`, `trx`, `sarif`, `exit-code`) cobrindo a maioria das stacks; flavors base por ecossistema com detecção por glob; seção `commands` (build, teste de um arquivo) levada aos prompts do planner e do executor; flavor do repositório proposto pelo modelo a partir do CI, validado pelo código (cada comando roda uma vez) e aprovado no painel.

### Duas camadas

- **Stack** (como compilar, testar, checar): `node`, `java-maven`, `dotnet`... Compartilhada, muda pouco. Mora em `flavors/<stack>/` no harness; cada repositório alvo diz a sua no `.orchestrator/flavor.yaml` (`extends: node`).
- **Produto** (o que o sistema é): ex. `diaconia`, `ecommerce-construcao`. Mora em `products/<produto>/` no harness e não herda uma stack: um produto pode ter repositórios de stacks diferentes (ex.: front em Angular e back em Node). O `product.yaml` lista esses repositórios pelo remoto, e o produto acrescenta base de conhecimento, critérios próprios na rubrica do review (ex.: dados de assistidos nunca em log; preço e estoque sempre recalculados no servidor), golden tasks do domínio e lições com escopo do produto ou de um dos seus repositórios (o remoto resolve a pendência das lições presas ao caminho absoluto).
- Um run combina as duas camadas: a stack do repositório e o produto a que ele pertence.
- Como um monolito modular: núcleo técnico compartilhado, um contexto delimitado por produto. A checagem de isolamento já garante que só os plugins do flavor do run carregam, e o código escolhe as bases do run (a da stack e a do produto): conhecimento de um produto nunca entra num run de outro.

### Onde cada coisa mora (escala para N pessoas)

Cenário: várias pessoas com o Orchestrator instalado, cada uma no seu domínio (e-commerce, contabilidade). Se o conhecimento de todos morasse num só harness, ele cresceria sem limite.

| Onde | O que guarda | Cresce com |
|---|---|---|
| Harness (repositório privado de cada pessoa ou time) | motor (pipelines, gates, prompts dos agentes, parsers, guards); `flavors/<stack>/` (comandos, rubrica, base e lições da stack); `products/<produto>/` (repositórios, base, rubrica, golden tasks e lições do produto) | as stacks e os produtos de quem mantém aquela cópia |
| Máquina (`~/.orchestrator`) | orçamento, modelos, registro de repositórios, runs, worktrees, aprovações de comandos, lições candidatas e lições só desta máquina, o índice quando existir | o uso de cada pessoa |
| Repositório alvo (`.orchestrator/flavor.yaml`) | só a stack (`extends`), comandos, checks extras, globs protegidos e denies | quase nada |

- Cada pessoa ou time mantém só os seus produtos na sua cópia do harness: o conhecimento de um domínio não entra na cópia de outro.
- Commitado no harness, o contexto é compartilhado por quem usa aquela cópia: a lição aprovada a partir do run de uma pessoa vale no run de outra, e mudanças na base passam por PR no harness.
- Produto com vários repositórios (ex.: front e back separados): o `product.yaml` lista todos pelo remoto. Não existe um "repositório do produto" à parte.

### Onde mora a base de conhecimento (o "RAG")

| Parte | Onde | Por quê |
|---|---|---|
| Conteúdo | harness: `flavors/<stack>/knowledge/` e `products/<produto>/knowledge/` | fonte da verdade: versionada, revisada por PR, sem infraestrutura; o cockpit enxerga todos os produtos, e o repositório alvo fica limpo |
| Versão | commit do harness, gravado no run em `harness_sha` | o run diz exatamente qual base usou, sem lock nem cache |
| Bases de um run | `knowledge.json` do run | o código escolhe só a da stack e a do produto do repositório: isolamento entre produtos |
| Código de seleção e busca | motor | genérico, igual para todo produto (o mesmo mecanismo das lições) |
| Índice, se um dia precisar | máquina, `~/.orchestrator`, isolado por produto | cache derivado do harness, refeito a partir do git a qualquer momento (#32) |

- Nada da base mora no repositório alvo.
- Começar sem índice: seleção por caminhos e palavras-chave basta para dezenas de entradas.
- Depois, busca textual local antes de embeddings: sem serviço externo, resultado reproduzível, e sem mandar o conteúdo do produto a outro fornecedor (a Anthropic não oferece embeddings; pesa com LGPD).
- Entidade externa só via servidor MCP declarado no `product.yaml`, somente leitura, com o conteúdo tratado como dado; e só quando o conhecimento nasce fora do código (ex.: regras fiscais mantidas pelo contador).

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

Um Markdown curto por entrada, versionado no harness (`products/<produto>/knowledge/` ou `flavors/<stack>/knowledge/`) e revisado como código:

- Frontmatter: `id`, `type` (`rule` | `glossary` | `decision` | `integration` | `failure` | `flow`), `product`, `scope` (globs e palavras-chave, como nas lições), `status` (`active` | `superseded`), `superseded_by`, `owner`, `reviewed_at`, `source`.
- Corpo: a regra em uma ou duas frases, o porquê, um exemplo fictício e onde fica no código.
- Cada regra é dita uma vez só; as outras entradas apontam para ela.

### Como chega ao contexto de cada etapa

- O código escolhe as bases do run, a da stack do repositório e a do produto a que ele pertence, lidas no commit do harness, e grava a escolha em `knowledge.json`.
- Sem busca vetorial no começo: seleção por `scope` (caminhos do plano e palavras do pedido), com teto de tokens por etapa, como as lições (`selectLessons`).
- Planner: regras, glossário, decisões e integrações tocadas. Reviewer: regras e compliance como critérios verificáveis. Executor: só as entradas que o plano citou por `id`.
- Toda entrada carregada aparece na aba Contexto (M2-16) com o motivo.
- A base é dado de referência, não instrução de sistema: o assembler a apresenta como material consultivo, e ela não pode afrouxar guards nem permissões.
- Busca vetorial (ou um servidor MCP declarado no `product.yaml`) só quando a base crescer a ponto de a seleção por regra falhar, e só se uma medição mostrar ganho.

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


### Matriz de pesos para detectar a stack (M4)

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
