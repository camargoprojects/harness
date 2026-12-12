# Visão e desenho de longo prazo

O trabalho a fazer está nas issues e milestones do GitHub (`camargoprojects/harness`). Este arquivo guarda o desenho que orienta essas issues. As decisões D1–D25 e o porquê de cada uma estão em `~/.claude/plans/orchestrator-decisions.md`.

## Flavors por stack e por produto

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
