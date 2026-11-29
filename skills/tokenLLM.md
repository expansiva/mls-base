# Skill: tokenLLM — onde fica a chave do llm e como usar sem imprimir

Para qualquer agente que precisa chamar o collab-llm ou conferir se uma máquina tem a chave.

**O que é:** a chave `cak_` da organização (hoje Collab.codes, `59482d41-517c-4fe5-860a-f47d7ad1911b`), criada no collab-auth. O llm confere a chave no auth e a organização pelo `X-Org-Id`; organização errada dá 403 `ORG_MISMATCH`. Decisões 103 e 104 do Wagner (29/11/2026). Organização completa: `todo/projetos/telegram/docs/tokenLLM_onde_fica_20261129.md`.

## Regra
- **O valor nunca aparece:** log, stdout/stderr, mensagem de erro, chat, mensagem entre sessões, linha de comando (`argv`), `todo/`, memória, git.
- Ler e passar só por nome, por arquivo `0600` ou por stdin.
- Conferir é dizer **presente/ausente**, nunca o valor, o tamanho ou o começo.

## Onde fica
| Lugar | Onde | Quem grava |
|---|---|---|
| VM remota | campo `tokenLLM` do parâmetro secreto `/collab/org/<org>/msg/aws`; o `collab msg configure` grava em `"collab-llm".tokenLLM` e `organizationId` (lido dos `/etc/collab/projects/*.json`) no `appconfig.json` do cm | sites (parâmetro); configure (appconfig) |
| VM nova / organização nova | a chave nasce no **ensure + configure do cm, manuais no admin** (sites, organização → collab-messages). A provisão grava o arquivo de projeto (passo `slot`) antes de `collab msg configure` (passo `messages`) | admin (pessoa) |
| Mac | `~/.config/collab/tokens/<projectId>.env`, pasta `0700`, arquivo `0600`: `TOKEN_LLM=…` e `COLLAB_ORG_ID=…` | só o Wagner |
| Lima | `appconfig.json` do cm da lima, pelo script da rt341 s2, que lê o arquivo do Mac | tester |

## Como conferir
- Mac: o conferidor da rt341 (`collab-runtime/scripts/token-llm-check.mjs`, quando commitado) imprime `present|absent` e o modo do arquivo.
- VM: a linha de log do configure (`tokenLLM: present|absent`, `organizationId=<uuid>`); o uso pelo cm, pela consulta `cm-log` do catálogo (`consultasPreAprovadasVm.md`).

## O que não fazer
- Não usar o segredo compartilhado `COLLAB_LLM_TOKEN` em código novo: ele será desligado (`llm_40`/`auth_03`) depois da prova nos quatro lugares.
- Não copiar a chave para outro arquivo, `.env` de repositório ou config de teste.
