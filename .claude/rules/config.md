---
paths:
  - "src/config/config.ts"
  - "src/config/project.ts"
  - "src/config/repos.ts"
  - "src/config/products.ts"
  - "products/**"
---
# Config and the project file

The defaults and the machine's `config.yaml` (`config.ts`); the target repository's `.orchestrator/flavor.yaml` (`project.ts`); the machine's registry of repositories, `repos.yaml` (`repos.ts`); the harness products, `products/<id>/product.yaml` (`products.ts`).

## Map

- Invariant 9: model ids live only in the config defaults (f158167, `src/config/config.ts`) → flavors and `config.yaml` override them → `test/architecture.test.ts`
- Project file approved by hash on this machine (aae02ad, `src/config/project.ts`) → its commands run only after approval, once per content; budget and models are refused in the repository's file → `test/project.test.ts`
- Repository registry (#39, `src/config/repos.ts`) → `repos.yaml` holds only git repositories, by real path, with the remote as `github.com/<owner>/<name>`; a refused path writes nothing; the first read imports what the panel knew → `test/repos.test.ts`
- Repository only with evidence (#40, `src/config/repos.ts` `resolveRepo`) → name or alias, path, GitHub remote, the run it continues or the developer's choice; otherwise the question with up to 3 options; no command or endpoint falls back to a default; the run records `repo_evidence` → `test/resolve-repo.test.ts`, `test/server.test.ts`
- Repository from a GitHub link (#44, `src/config/repos.ts` `addRepoFromUrl`) → a registered remote is returned as is; otherwise `gh repo clone` into `projects_dir/<name>` (default: the folder that holds the harness); a folder already there is used only when it is a clone of the same remote; nothing is deleted → `test/repos.test.ts`
- Products in the harness (#46, `src/config/products.ts`) → `products/<id>/product.yaml` lists its repositories by GitHub remote; the target repository never says its product; an id that is not its folder or a remote in two products is an error citing the files; the product's name or alias names its repositories in `resolveRepo` (one resolves, several are the options), after the repository's own name; `orc doctor --repo` shows it → `test/products.test.ts`
