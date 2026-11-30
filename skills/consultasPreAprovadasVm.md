# Skill: pedir uma consulta de leitura pré-aprovada na VM (app 102047)

Para qualquer planner que precisa de um dado da VM remota do 102047 ou do cm dele: log, usuário, sala, versão, release, processo, registro.

O catálogo, os limites e a pré-aprovação estão em `todo/runtime/docs/consultas_pre_aprovadas_102047.md`.

## Quando usar
- O dado está numa das 8 consultas do catálogo (parâmetros no formato `nome=valor`, janelas em UTC ISO de no máximo 2 h):

  | consulta | parâmetros |
  |---|---|
  | `cm-log` | `de`, `ate`, `marcadores` (separados por `;`), `usuario` opcional (userId ou e-mail) |
  | `cm-usuario` | `email` ou `userId` |
  | `cm-sala` | `threadId` ou `email`; `userId` opcional |
  | `cm-versao` | — (mostra também `configured`, `organization`, `source`) |
  | `cm-partida` | — (últimas linhas `[config]`, `[config_error]`, `[llm] tokenLLM ok` por arquivo + uptime do `msg` e `msg-worker`) |
  | `projeto` | — |
  | `release` | — |
  | `processos` | `de`, `ate` |
  | `organizacao-da-sessao` | `email` ou `userId` |
- O `cm-log` lê também os `pm2-*-out` (últimos 3 dias).
- O app é o 102047. Outro app, ou uma consulta fora do catálogo, se pede como hoje, e o Wagner aprova a cada vez.
- É na VM remota. A lima é do tester: peça por `toTester_<slug>.md`.

## Como pedir
1. Crie `todo/runtime/tasks/backlog/from<SuaFila>_consulta_<slug>_<AAAAMMDD>.md`:
   ```
   <!-- status: backlog | consulta pré-aprovada | de: <sua fila> | para: runtime | app: 102047 | <data> | fecha quando: a saída volta neste arquivo | -->
   # Consulta: <nome do catálogo>
   - parâmetros: <nome=valor, …>   (janela de log em UTC, no máximo 2 h)
   - por quê: <uma linha>
   ## Resposta do runtime
   ```
2. Avise o **runtime planner** por mensagem. Ele repassa ao supervisor. Não peça ao supervisor direto.
3. A resposta volta no mesmo arquivo, com a saída do script sem edição.

## O que nunca vem
Token, chave, segredo, texto de mensagem, conteúdo de `storage`, lista de autoridades, e-mail inteiro (sai mascarado). Se precisar de algo disso, não é consulta do catálogo: leve ao Wagner.
