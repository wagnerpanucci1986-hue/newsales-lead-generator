# Entrada de leads (agente de captação e outros sistemas)

Um agente externo (por exemplo, o agente SDR de captação que roda de madrugada) pode mandar leads direto para **Contatos**. Cada lote entra:
- numa lista, com etiquetas;
- com o telefone normalizado;
- sem duplicar quem já existe (só completa campos vazios);
- deixando de fora quem está na lista de bloqueio.

**A entrada só grava contatos.** Iniciar campanha continua sendo decisão de uma pessoa, na tela de Campanhas.

## Qual caminho usar

| Onde o agente roda | Caminho | O que configurar |
|---|---|---|
| **No mesmo computador do sistema** (Claude Code no seu PC, uma tarefa agendada do Windows) | **Pasta** | Nada. O agente salva o arquivo em `entrada-leads`, ao lado do `docker-compose.yml`. |
| **Em outro computador da mesma rede** | **API** | Gerar uma chave em Configurações → Entrada de leads e usar o endereço do PC na rede, por exemplo `http://192.168.0.10/api/ingest/leads`. |
| **Na nuvem** (Claude Code na web, servidor externo) | **API** | O sistema precisa estar acessível pela internet: hospedado num servidor ou exposto com um túnel (Cloudflare Tunnel, por exemplo). `http://localhost` só funciona no próprio PC. |

## Formato do lote (JSON)

```json
{
  "origem": "agente-sdr-captacao",
  "loteId": "2026-12-05",
  "lista": "Captação 05/12",
  "etiquetas": ["Agente SDR", "Uniformes"],
  "baseLegal": "Base pública de CNPJ — prospecção B2B (legítimo interesse)",
  "verificarWhatsapp": true,
  "leads": [
    {
      "telefone": "(43) 99977-1234",
      "nome": "Joana Lima",
      "empresa": "Uniformes Lima Ltda",
      "email": "joana@uniformeslima.com.br",
      "cnpj": "12.345.678/0001-90",
      "cidade": "Londrina",
      "uf": "PR",
      "segmento": "Confecção de uniformes",
      "campos": { "porte": "EPP", "fonte": "Receita Federal" }
    }
  ]
}
```

| Campo | Obrigatório | Para que serve |
|---|---|---|
| `origem` | sim | Quem mandou. Aparece no histórico e na origem do contato. |
| `loteId` | recomendado | Identifica o lote. Se o agente reenviar o mesmo `loteId` (por exemplo, numa nova tentativa depois de erro de rede), nada é importado de novo e a resposta é a do envio anterior. |
| `lista` | não | Nome da lista de destino. É criada se não existir. Sugestão: uma por dia. |
| `etiquetas` | não | Até 10. As que não existem são criadas. |
| `baseLegal` | recomendado | Como o lead foi obtido (LGPD). Fica gravado no contato. |
| `verificarWhatsapp` | não | `true` verifica, logo depois, quem tem WhatsApp, usando um número conectado. |
| `leads` | sim | De 1 a 1.000 por lote. |

**Campos de cada lead**
- `telefone` (ou `phone`) é o único obrigatório. Aceita com ou sem máscara, com ou sem 55.
- `nome`, `empresa`, `email`: vão para os campos do contato.
- `cnpj`, `cidade`, `uf`, `segmento`, `site`, `instagram`, `observacao`, ou qualquer outro campo em `campos`: viram variáveis da mensagem (`{{cidade}}`, `{{segmento}}`…) e aparecem para a IA do SDR no atendimento.

## Pela API

```
POST {endereço do sistema}/api/ingest/leads
Authorization: Bearer nsl_...
Content-Type: application/json
```

A chave é gerada em **Configurações → Entrada de leads** e aparece uma vez só. Ela pode ser revogada na mesma tela.

Exemplo no PowerShell:
```powershell
$corpo = Get-Content lote.json -Raw -Encoding UTF8
Invoke-RestMethod -Method Post -Uri "http://localhost/api/ingest/leads" -Headers @{ Authorization = "Bearer $env:NEWSALES_INGEST_KEY" } -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($corpo))
```

Exemplo com curl:
```bash
curl -X POST "$NEWSALES_URL/api/ingest/leads" -H "Authorization: Bearer $NEWSALES_INGEST_KEY" -H "Content-Type: application/json" --data @lote.json
```

**Resposta**
```json
{
  "importId": "…",
  "repetido": false,
  "recebidos": 100,
  "novos": 93,
  "atualizados": 4,
  "invalidos": 2,
  "bloqueados": 1,
  "verificacaoWhatsapp": "agendada",
  "erros": [{ "linha": 17, "motivo": "telefone 4399: quantidade de dígitos inválida (esperado DDD + número)" }]
}
```

**Erros**
- **401**: chave errada ou revogada.
- **400**: formato inválido; a mensagem diz o campo.
- **429**: mais de 30 envios por minuto.

Telefone ruim **não** derruba o lote: ele aparece em `erros`, e o resto entra.

## Pela pasta

**Pasta fixa (recomendado).** Por padrão a pasta é `entrada-leads`, dentro da pasta do sistema, que muda a cada atualização. Para o agente ter sempre o mesmo endereço, crie uma pasta fixa (ex.: `C:\NewSales\entrada-leads`), coloque no `.env` a linha `ENTRADA_LEADS=C:/NewSales/entrada-leads` (com barras normais) e rode `docker compose up -d`. Como o `.env` é copiado a cada atualização, o endereço não muda mais.


1. O agente salva o lote como `.json` (mesmo formato acima) na pasta `entrada-leads`. Também aceita `.csv` ou `.xlsx` com cabeçalho na 1ª linha, como `Nome;Telefone;Empresa;Cidade`. Nesse caso, a lista leva o nome do arquivo e a etiqueta é "Entrada automática".
2. A cada minuto, o sistema importa os arquivos parados há pelo menos 30 segundos, para não pegar um arquivo ainda sendo gravado.
3. Arquivo importado vai para `entrada-leads/processados`, com um `.resultado.json` ao lado (a mesma resposta da API).
4. Arquivo com problema vai para `entrada-leads/erros`, com um `.erro.txt` explicando o motivo.

Dica: grave primeiro com outra extensão (`lote.json.tmp`) e renomeie para `.json` no fim. Assim o sistema nunca lê um arquivo pela metade.

## Instruções para colar no agente de captação

> Ao terminar a captação, entregue os leads à plataforma de WhatsApp da New Sales em **um lote JSON** com este formato: `origem` = "agente-sdr-captacao"; `loteId` = a data no formato AAAA-MM-DD (acrescente -2, -3 se houver mais de um lote no dia); `lista` = "Captação DD/MM"; `etiquetas` = ["Agente SDR", segmento]; `baseLegal` = a origem real dos dados (ex.: "Base pública de CNPJ — prospecção B2B"); `verificarWhatsapp` = true; `leads` = até 1.000 itens com `telefone` (obrigatório), `nome`, `empresa`, `email`, `cnpj`, `cidade`, `uf`, `segmento` e outros dados úteis em `campos`.
>
> **Se a plataforma estiver no mesmo computador:** salve como `entrada-leads/captacao-AAAA-MM-DD.json.tmp` dentro da pasta do sistema e renomeie para `.json` ao terminar. Depois de 1 a 2 minutos, confira o resultado em `entrada-leads/processados/*.resultado.json`, ou o motivo em `entrada-leads/erros/*.erro.txt`.
>
> **Se for pela API:** faça `POST {URL}/api/ingest/leads` com `Authorization: Bearer` e a chave guardada no segredo `NEWSALES_INGEST_KEY`. Em erro de rede ou 5xx, tente de novo com o mesmo `loteId` (não duplica). Em 400, corrija o formato pela mensagem.
>
> Regras:
> - Só envie leads com telefone.
> - Não envie quem pediu para não ser contatado.
> - Nunca inicie campanhas: a entrega termina na importação.
> - Registre no relatório da madrugada os números da resposta (novos, atualizados, inválidos, bloqueados).

## O que foi construído

| Parte | Onde |
|---|---|
| Lote → Contatos (normalização, lista, etiquetas, bloqueio, lote repetido, verificação de WhatsApp) | `apps/api/src/ingest/leads.ts` |
| Chaves de acesso (só o hash é guardado) | `apps/api/src/ingest/tokens.ts` |
| Pasta de entrada (JSON, CSV, XLSX) | `apps/api/src/ingest/folder.ts`, montada em `docker-compose.yml` |
| Rotas `/api/ingest/*` | `apps/api/src/modules/ingest/routes.ts` |
| Cartão em Configurações | `apps/web/src/components/settings/IngestCard.tsx` |

## Como foi verificado

- **3 testes novos, que passam:**
  - chaves: criar, conferir, revogar, hash guardado;
  - lote: normalização, lista, etiquetas, campos extras, contato existente preservado, bloqueado de fora, telefone ruim reportado por linha, lote repetido;
  - pasta: JSON, CSV, arquivo ruim e espera pelo fim da gravação.
- **Chamada HTTP real ao servidor:** sem chave → 401; formato ruim → 400 com o motivo; lote válido → importado, com o telefone ruim listado em `erros`.

## Riscos e limitações

1. **Acesso pela internet.** Para um agente na nuvem, o sistema precisa estar publicado. Use HTTPS e guarde a chave como segredo; uma chave vazada permite incluir contatos, mas não ler dados.
2. **Qualidade do lead é responsabilidade do agente.** O sistema valida telefone e bloqueio, não a aderência do lead. Lotes ruins viram campanha ruim e risco de banimento.
3. **LGPD.** O campo `baseLegal` registra a origem, mas não a torna legítima: a captação tem de seguir as mesmas regras da base de CNPJ.
4. **Pasta no Windows.** Funciona com o Docker Desktop. Se o agente gravar com outra conta do Windows, confira se a pasta pode ser lida e alterada pelo Docker.
