import type { IFeedback } from '#models/Feedback.ts';

const lists = {
  information: '📖 Information',
  bugreport: '🐛 Bug Reports',
  suggestion: '💡 Suggestions',
  accepted: '✅ Accepted',
  investigating: '🔍 Investigating',
  found: '🎯 Cause Found',
  planned: '📅 Planned',
  progress: '🛠️ In Progress',
  testing: '🧪 Testing',
  release: '📦 Pending Release',
  resolved: '🚀 Completed',
  rejected: '❌ Rejected / Duplicates',
};
export const priorities = ['Low', 'Medium', 'High', 'Critical'];
const colors: Record<string, string> = {
  Bug: 'blue',
  Suggestion: 'purple',
  Critical: 'red',
  High: 'orange',
  Medium: 'yellow',
  Low: 'green',
  'Known Issue': 'black',
};
type Item = { id: string; name: string };
type Card = Item & { shortUrl: string; idList: string; idLabels: string[]; desc: string };
type Board = Item & { lists: Item[]; labels: Item[]; cards: Card[]; shortUrl: string };
const board = process.env.TRELLO_BOARD_ID;
export const enabled = !!(board && process.env.TRELLO_KEY && process.env.TRELLO_TOKEN);

async function call<T>(
  method: string,
  path: string,
  params: Record<string, string> = {},
  file?: FormData,
): Promise<T> {
  const url = new URL('https://api.trello.com/1/' + path);
  url.search = new URLSearchParams({ key: process.env.TRELLO_KEY!, token: process.env.TRELLO_TOKEN! }).toString();
  const body = method === 'GET' ? undefined : (file ?? new URLSearchParams(params));
  if (method === 'GET') for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { method, body, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Trello ${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}

export async function setup() {
  if (!enabled) throw new Error('Trello not configured');
  const data = await call<Board>('GET', 'boards/' + board, {
    fields: 'name,shortUrl',
    lists: 'open',
    labels: 'all',
    cards: 'open',
    card_fields: 'name,idList,idLabels,shortUrl,desc',
  });
  const ids = new Map<string, string>();
  for (const [key, name] of Object.entries(lists)) {
    const list =
      data.lists.find((l) => l.name === name) ??
      (await call<Item>('POST', 'lists', { name, idBoard: data.id, pos: 'bottom' }));
    ids.set(key, list.id);
  }
  for (const [name, color] of Object.entries(colors)) {
    const label =
      data.labels.find((l) => l.name === name) ??
      (await call<Item>('POST', 'labels', { name, color, idBoard: data.id }));
    ids.set(name, label.id);
  }
  const forum =
    'https://discord.com/channels/810129117260283915/' + (process.env.FEEDBACK_FORUM_ID ?? '1552249984580198430');
  for (const [name, desc] of Object.entries({
    'Welcome to Glow Haven': 'Track bugs and suggestions here. Open a card for its Discord discussion.',
    'How to report':
      'Use /report bugs or /suggestion, or choose Bug or Suggestion in the feedback forum. Never include account details or secrets.',
    'Status guide': 'Pending Release means a fix is ready. Completed means it has shipped.',
    'Useful links': forum + '\nhttps://glowhaven.site',
  })) {
    if (!data.cards.some((c) => c.name === name))
      await call('POST', 'cards', { idList: ids.get('information')!, name, desc, pos: 'bottom' });
  }
  return { ...data, ids };
}
export type Snapshot = Awaited<ReturnType<typeof setup>>;

export const known = (f: IFeedback) =>
  f.type === 'bugreport' &&
  !['pending', 'resolved', 'rejected', 'duplicate'].includes(f.status) &&
  (f.visible ?? ['investigating', 'found', 'progress', 'testing', 'release'].includes(f.status));
export function destination(f: IFeedback) {
  return f.status === 'pending' ? f.type : f.status === 'duplicate' ? 'rejected' : f.status;
}
export function lookup(data: Snapshot, f: IFeedback) {
  return (
    data.cards.find((c) => c.id === f.trelloCardId) ??
    data.cards.find((c) => c.name.startsWith('[' + f.ref + '] '))
  );
}
export function incoming(data: Snapshot, card: Card, f: IFeedback) {
  const key = Object.keys(lists).find((k) => data.ids.get(k) === card.idList);
  const status = key === f.type ? 'pending' : key;
  const priority = priorities.find((p) => card.idLabels.includes(data.ids.get(p)!));
  const visible = card.idLabels.includes(data.ids.get('Known Issue')!);
  return {
    ...(status && destination(f) !== key && allowed(f).includes(status) ? { status } : {}),
    ...(priority && priority !== f.priority ? { priority } : {}),
    ...(visible !== known(f) && f.type === 'bugreport' ? { visible } : {}),
  };
}
export function allowed(f: Pick<IFeedback, 'type'>) {
  return [
    'pending',
    'accepted',
    ...(f.type === 'bugreport' ? ['investigating', 'found'] : ['planned']),
    'progress',
    'testing',
    'release',
    'resolved',
    'rejected',
    'duplicate',
  ];
}
export function publicText(s: string) {
  return s.replace(
    /https?:\/\/\S+|\S+@\S+|\b\d{15,}\b|\b[\w.-]{30,}\b|(?:password|token|secret|contraseña|authorization)\s*[:=]\s*[^\n]+/gi,
    '[redacted]',
  );
}
export async function syncCard(data: Snapshot, f: IFeedback, link: string) {
  const current = lookup(data, f);
  const labels = [f.type === 'bugreport' ? 'Bug' : 'Suggestion', f.priority, ...(known(f) ? ['Known Issue'] : [])];
  const extra = current?.idLabels.filter((id) => !Object.keys(colors).some((k) => data.ids.get(k) === id)) ?? [];
  const params = {
    idList: data.ids.get(destination(f))!,
    name: '[' + f.ref + '] ' + publicText(f.titleEn || f.title).slice(0, 160),
    desc: [
      publicText(f.descriptionEn || f.description).slice(0, 5000),
      'Status · ' + f.status,
      'Votes · ' + f.votes.length,
      publicText(f.note || ''),
      f.workaround && 'Workaround · ' + publicText(f.workaround),
      link,
    ]
      .filter(Boolean)
      .join('\n\n'),
    idLabels: [...labels.map((l) => data.ids.get(l)), ...extra].join(','),
  };
  if (
    current &&
    current.name === params.name &&
    current.desc === params.desc &&
    current.idList === params.idList &&
    current.idLabels.slice().sort().join(',') === params.idLabels.split(',').sort().join(',')
  )
    return current;
  const card = current
    ? await call<Card>('PUT', 'cards/' + current.id, params)
    : await call<Card>('POST', 'cards', params);
  if (current) Object.assign(current, card);
  else data.cards.push(card);
  return card;
}
export async function upload(id: string, files: Map<string, Buffer>) {
  if (!files.size) return;
  const path = 'cards/' + id + '/attachments';
  const existing = await call<Item[]>('GET', path);
  for (const [name, bytes] of files) {
    if (existing.some((a) => a.name === name)) continue;
    const form = new FormData();
    form.set('name', name);
    form.set('file', new Blob([new Uint8Array(bytes)], { type: 'image/webp' }), name);
    await call('POST', path, {}, form);
  }
}
