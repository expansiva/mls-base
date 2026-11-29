# Skill: tokenLLM — onde fica a chave do llm e como usar sem imprimir

Para qualquer agente que precisa chamar o collab-llm ou conferir se uma máquina tem a chave.

**O que é:** a chave `cak_` da organização (hoje Collab.codes, `59482d41-517c-4fe5-860a-f47d7ad1911b`), criada no collab-auth. O llm confere a chave no auth e a organização pelo `X-Org-Id`; organização errada dá 403 `ORG_MISMATCH`. Decisões 103 e 104 do Wagner (29/11/2026). Organização completa: `todo/projetos/telegram/docs/tokenLLM_onde_fica_20261129.md`.

## Regra (Wagner, 29/11: "não é secreto", tem de estar acessível ao Mac, ao collab-msg e à lima)
- Para chamar o llm são **três** informações: o token (`Authorization: Bearer`), o id da organização (`X-Org-Id`) e o e-mail do usuário (`X-User-Id`).
- O token **não vai para git, `todo/` nem memória** (os repositórios são publicados); fica nos lugares da tabela. Em log e em conferência, basta dizer presente/ausente.

## Onde fica
| Lugar | Onde | Quem grava |
|---|---|---|
| VM remota | campo `tokenLLM` do parâmetro secreto `/collab/org/<org>/msg/aws`; o `collab msg configure` grava em `"collab-llm".tokenLLM` e `organizationId` (lido dos `/etc/collab/projects/*.json`) no `appconfig.json` do cm | sites (parâmetro); configure (appconfig) |
| VM nova / organização nova | a chave nasce no **ensure + configure do cm, manuais no admin** (sites, organização → collab-messages). A provisão grava o arquivo de projeto (passo `slot`) antes de `collab msg configure` (passo `messages`) | admin (pessoa) |
| Mac e collab-msg (host local) | `mls-base/.env` (fora do git): `COLLAB_LLM_TOKEN` (o tokenLLM), `COLLAB_LLM_ORG_ID`, `COLLAB_LLM_USER_EMAIL`, junto com `COLLAB_LLM_BASE_URL` | collab-workspace (tem o valor) |
| Lima | `appconfig.json` do cm da lima, pelo script `collab-runtime/scripts/lima-token-llm.mjs`, que lê o `mls-base/.env` | tester |

## Como conferir
- Mac: `node collab-runtime/scripts/token-llm-check.mjs` diz se as três chaves estão no `mls-base/.env`.
- VM: a linha de log do configure (`tokenLLM: present|absent`, `organizationId=<uuid>`); o uso pelo cm, pela consulta `cm-log` do catálogo (`consultasPreAprovadasVm.md`).

## O que não fazer
- Não usar o segredo compartilhado `COLLAB_LLM_TOKEN` em código novo: ele será desligado (`llm_40`/`auth_03`) depois da prova nos quatro lugares.
- Não criar outro arquivo para a chave no Mac: o lugar é o `mls-base/.env`.
