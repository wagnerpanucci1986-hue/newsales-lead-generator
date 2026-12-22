import type Anthropic from '@anthropic-ai/sdk';
import { getSetting } from '../lib/settings.js';
import { createMessage } from '../sdr/model.js';
import { ASSISTANT_TOOLS, runAssistantTool, type AssistantContext } from './tools.js';

const MAX_TURNS = 12;
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1']);

export type ChatMessage = { role: 'user' | 'assistant'; content: string };

/** Como o sistema funciona: base para responder dúvidas de uso. Fica em cache junto com as regras. */
const MANUAL = `# Manual do sistema NewSales WhatsApp
- **Números** (até 10): conectados por QR Code (WhatsApp > Dispositivos conectados). "Desvincular" + "Conectar" no mesmo card troca o aparelho sem perder histórico; "Remover" apaga o cadastro (as campanhas dele param: use "Trocar números" na campanha). Status: Conectado, Conectando, Aguardando QR, Desconectado, Suspeito (pausado automaticamente por falhas em sequência ou queda nas entregas; liberar em Números), Banido.
- **Aquecimento**: número novo começa com 20 disparos de campanha por dia e cresce 25% ao dia até o limite diário do número. Limite atingido: volta no dia seguinte, dentro da janela da campanha. Sem aquecimento, recomendação de 50 a 80 por dia.
- **Campanhas**: público por listas/etiquetas, texto com variáveis {{primeiro_nome}} e spintax {Olá|Oi}, variações geradas pela IA, anexo, janela de horário e dias, intervalo aleatório entre envios e pausa longa a cada N mensagens, rodízio entre os números escolhidos. Status: rascunho, agendada, em andamento, pausada, concluída, cancelada. O card mostra o motivo quando está parada. Opt-out: quem responde SAIR é descadastrado (LGPD).
- **IA SDR (Lici)**: atende quem responde à campanha (opção "Atender todo lead de campanha"), qualifica, consulta o Google Agenda dos consultores e marca reunião com link do Meet. Follow-ups para quem não responde: 2, 5 e 10 dias, só dentro da janela de follow-up (SDR (IA) → Follow-up); depois do último, encerra como frio. Lembretes de reunião na véspera e no dia. Na conversa: Ligar IA, Assumir (pausar IA), Desligar. Configuração em SDR (IA): abas Configuração (persona, consultores, base de conhecimento), Reuniões (dias, horário, duração, antecedência mínima), Follow-up (dias de espera e janela de envio) e Google Agenda.
- **Conversas**: caixa unificada de todos os números, atribuição, etiquetas, status (aberta, aguardando, fechada), corretor ✨ nas mensagens manuais.
- **Contatos**: importação CSV/Excel com deduplicação e validação de telefone BR, listas, etiquetas, campos personalizados, blacklist.
- **Captação**: base de CNPJ com filtros; Instagram (busca de perfis comerciais); entrada de leads por API (token) ou pasta.
- **Automações**: respostas automáticas por palavra-chave e horário.
- **Atualizar o sistema (PC Windows)**: baixar o ZIP da branch, extrair em C:\\NewSales\\vNN, copiar o .env da versão anterior e rodar "docker compose up -d --build" no PowerShell dentro da pasta.`;

function systemPrompt(tz: string, now: Date): Anthropic.Beta.BetaTextBlockParam[] {
  const agora = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, dateStyle: 'full', timeStyle: 'short' }).format(now);
  return [
    {
      type: 'text',
      text: `Você é o assistente do painel NewSales WhatsApp, usado pelo gestor do Grupo New Sales. Responde dúvidas sobre o sistema e traz números e relatórios a partir dos dados reais.

# Regras
- Para qualquer número, status, lista ou relatório, use as ferramentas. Nunca invente dado, métrica, nome ou data. Se a ferramenta não trouxer, diga que não há esse dado.
- Responda em português do Brasil, direto ao ponto. Use markdown simples: títulos curtos (##), listas, **negrito** e tabelas (| a | b |) para comparar números. Percentuais com uma casa decimal quando úteis.
- Datas e horas no fuso do sistema, no formato brasileiro (dd/mm, HH:MM). "Hoje", "ontem" e "esta semana" partem da data atual informada abaixo; semana vai de segunda a domingo.
- Ações (pausar ou retomar campanha, trocar números, ligar/pausar/desligar IA numa conversa, agendar follow-up, liberar número) só por ferramenta, e elas apenas criam uma proposta: diga claramente que o usuário precisa clicar em **Confirmar** e nunca afirme que já foi feito. Não proponha ação que o usuário não pediu; se achar útil, sugira em texto.
- Não há ferramenta para conectar números, criar campanhas, apagar dados, mudar usuários ou configurações: explique onde fazer isso no painel.
- Quando algo estiver parado ou com problema, aponte a causa provável e o próximo passo.
- Ao citar um lead, use nome e empresa; telefone só se pedirem.

${MANUAL}`,
      cache_control: { type: 'ephemeral' },
    },
    { type: 'text', text: `Agora: ${agora} (fuso ${tz}). Data ISO de hoje: ${new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now)}.` },
  ];
}

export interface AssistantReply {
  text: string;
  actions: { id: string; summary: string }[];
  usage: { input: number; output: number };
}

export async function askAssistant(history: ChatMessage[], userId: string, now = new Date()): Promise<AssistantReply> {
  const sdr = await getSetting('sdr');
  const hours = await getSetting('businessHours');
  const ctx: AssistantContext = { userId, timezone: hours.timezone, now, proposals: [] };
  const messages: Anthropic.Beta.BetaMessageParam[] = history.map((m) => ({ role: m.role, content: m.content }));
  const usage = { input: 0, output: 0 };

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await createMessage({
      model: sdr.model,
      max_tokens: 16000,
      system: systemPrompt(hours.timezone, now),
      tools: ASSISTANT_TOOLS,
      messages,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      ...(FALLBACK_MODELS.has(sdr.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    });
    usage.input += res.usage.input_tokens;
    usage.output += res.usage.output_tokens;
    if (res.stop_reason === 'refusal') return { text: 'Não consigo responder a esse pedido.', actions: ctx.proposals, usage };
    messages.push({ role: 'assistant', content: res.content });
    if (res.stop_reason === 'pause_turn') continue;
    const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (res.stop_reason === 'tool_use' && uses.length) {
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const use of uses) {
        const r = await runAssistantTool(use.name, use.input, ctx);
        results.push({ type: 'tool_result', tool_use_id: use.id, content: r.text, is_error: r.isError || undefined });
      }
      messages.push({ role: 'user', content: results });
      continue;
    }
    const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (res.stop_reason === 'max_tokens') return { text: `${text}\n\n_(resposta cortada: peça um recorte menor)_`, actions: ctx.proposals, usage };
    return { text: text || 'Pronto.', actions: ctx.proposals, usage };
  }
  return { text: 'A consulta ficou longa demais. Tente uma pergunta mais específica.', actions: ctx.proposals, usage };
}
