import { prisma } from '../lib/prisma.js';
import { randomToken, sha256 } from '../lib/crypto.js';

// Chaves de acesso da entrada de leads. Só o hash é guardado; a chave aparece uma vez, ao criar.
const KEY = 'ingest.tokens';

export interface IngestToken {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  createdAt: string;
  lastUsedAt: string | null;
}

async function load(): Promise<IngestToken[]> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  return ((row?.value as { tokens?: IngestToken[] } | undefined)?.tokens ?? []).filter((t) => t.hash);
}
async function save(tokens: IngestToken[]): Promise<void> {
  const value = { tokens: tokens as object[] };
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
}

export const publicToken = ({ hash: _h, ...t }: IngestToken) => t;
export const listTokens = async () => (await load()).map(publicToken);

export async function createToken(name: string): Promise<{ token: string; info: ReturnType<typeof publicToken> }> {
  const token = `nsl_${randomToken(30)}`;
  const t: IngestToken = { id: randomToken(8), name, prefix: token.slice(0, 10), hash: sha256(token), createdAt: new Date().toISOString(), lastUsedAt: null };
  await save([...(await load()), t]);
  return { token, info: publicToken(t) };
}

export async function revokeToken(id: string): Promise<boolean> {
  const tokens = await load();
  const rest = tokens.filter((t) => t.id !== id);
  await save(rest);
  return rest.length < tokens.length;
}

/** Confere a chave e marca o último uso. Devolve o nome da chave, ou null. */
export async function checkToken(token: string | undefined): Promise<string | null> {
  if (!token?.startsWith('nsl_')) return null;
  const tokens = await load();
  const hash = sha256(token);
  const t = tokens.find((x) => x.hash === hash);
  if (!t) return null;
  t.lastUsedAt = new Date().toISOString();
  await save(tokens);
  return t.name;
}
