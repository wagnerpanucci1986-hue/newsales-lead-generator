// Assistente do sistema: consulta dados reais pelas ferramentas e só executa ação confirmada.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import { confirmAction } from '../src/assistant/actions.js';
import { askAssistant } from '../src/assistant/agent.js';
import { prisma } from '../src/lib/prisma.js';
import { closeQueues } from '../src/lib/queues.js';
import { redis } from '../src/lib/redis.js';
import { setModelForTests } from '../src/sdr/model.js';

const PREFIX = 'tassist-';
const USER = 'tassist-user';
const requests: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
let script: Partial<Anthropic.Beta.BetaMessage>[] = [];
const reply = (content: unknown[], stop: string): Partial<Anthropic.Beta.BetaMessage> => ({
  id: 'msg',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: content as never,
  stop_reason: stop as never,
  usage: { input_tokens: 10, output_tokens: 5 } as never,
});
const text = (t: string) => reply([{ type: 'text', text: t }], 'end_turn');
const tools = (...uses: [string, unknown][]) => reply(uses.map(([name, input], i) => ({ type: 'tool_use', id: `tu_${requests.length}_${i}`, name, input })), 'tool_use');
const lastToolResults = () => requests.at(-1)!.messages.at(-1)!.content as Anthropic.Beta.BetaToolResultBlockParam[];

let campaignId = '';

before(async () => {
  const number = await prisma.waNumber.create({ data: { nickname: `${PREFIX}numero`, status: 'CONNECTED' } });
  campaignId = (await prisma.campaign.create({ data: { name: `${PREFIX}campanha`, body: 'Oi', status: 'RUNNING', startedAt: new Date(), numbers: { create: [{ numberId: number.id }] } } })).id;
  setModelForTests(async (params) => {
    requests.push(structuredClone(params));
    const next = script.shift();
    if (!next) throw new Error('roteiro do teste acabou');
    return next as Anthropic.Beta.BetaMessage;
  });
});

after(async () => {
  setModelForTests(null);
  await prisma.campaign.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.waNumber.deleteMany({ where: { nickname: { startsWith: PREFIX } } });
  await closeQueues();
  await prisma.$disconnect();
  redis.disconnect();
});

test('consulta: usa as ferramentas e responde com os dados', async () => {
  script = [tools(['listar_numeros', {}], ['listar_campanhas', { busca: PREFIX }]), text('Tudo certo.')];
  const r = await askAssistant([{ role: 'user', content: 'Como estão os números?' }], USER);
  assert.equal(r.text, 'Tudo certo.');
  assert.deepEqual(r.actions, []);
  const [numeros, campanhas] = lastToolResults();
  assert.match(String(numeros!.content), new RegExp(`${PREFIX}numero`));
  assert.match(String(campanhas!.content), new RegExp(`${PREFIX}campanha`));
  assert.match(String((requests[0]!.system as Anthropic.Beta.BetaTextBlockParam[])[0]!.text), /Nunca invente/);
});

test('ação: vira proposta e só acontece com a confirmação de quem pediu', async () => {
  script = [tools(['pausar_campanha', { campanha_id: campaignId }]), text('Clique em Confirmar para pausar.')];
  const r = await askAssistant([{ role: 'user', content: 'Pausa a campanha' }], USER);
  assert.equal(r.actions.length, 1);
  assert.match(r.actions[0]!.summary, /Pausar a campanha/);
  assert.match(String(lastToolResults()[0]!.content), /NÃO foi feita/);
  assert.equal((await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } })).status, 'RUNNING', 'proposta não muda nada');

  await assert.rejects(confirmAction(r.actions[0]!.id, 'outra-pessoa'), /Só quem pediu/);
  // A tentativa de outra pessoa consome a proposta: precisa pedir de novo.
  script = [tools(['pausar_campanha', { campanha_id: campaignId }]), text('Confirme.')];
  const again = await askAssistant([{ role: 'user', content: 'Pausa a campanha' }], USER);
  assert.match(await confirmAction(again.actions[0]!.id, USER), /Feito/);
  assert.equal((await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } })).status, 'PAUSED');
  await assert.rejects(confirmAction(again.actions[0]!.id, USER), /expirou ou já foi feita/);
});

test('ação inválida volta como erro para a IA, sem proposta', async () => {
  script = [tools(['pausar_campanha', { campanha_id: campaignId }]), text('Ela já está pausada.')];
  const r = await askAssistant([{ role: 'user', content: 'Pausa de novo' }], USER);
  assert.deepEqual(r.actions, []);
  assert.equal(lastToolResults()[0]!.is_error, true);
});
