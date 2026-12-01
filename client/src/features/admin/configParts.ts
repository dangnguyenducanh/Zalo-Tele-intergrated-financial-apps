import type { ConfigBody, ConfigKind, SkillBody, ToolBody } from './adminApi';

// Helpers of the Prompts and Skills & tools pages (docs/05 §5.12.5): the form of a skill, the rules the page checks before it asks, and the diff of two versions.

export const PROMPT_MAX = 20_000; // characters: the agent refuses a longer prompt (CONFIG_INVALID), so the page says so before sending
export const NOTE_MAX = 200;
export const TIMEOUT_MIN = 100;
export const TIMEOUT_MAX = 60_000; // ms, docs/02 §2.13.4 (read_receipt runs at 50,000)

type Lang = 'vi' | 'en';
// A skill as the form holds it: lists as text, one item a line, numbers as text while they are typed.
export type SkillForm = {
  enabled: boolean;
  description: string;
  examples: string;
  triggers: string;
  pairs: { entity: 'category' | 'wallet'; phrases: string }[];
  followups: { vi: string; en: string }[];
  templates: Record<Lang, { answer: string; sources: string; empty: string }>;
  maxSteps: string;
};

const lines = (items: string[]) => items.join('\n');
const items = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

export function toSkillForm(body: SkillBody): SkillForm {
  const template = (lang: Lang) => ({ answer: body.templates[lang].answer, sources: body.templates[lang].sources, empty: body.templates[lang].empty ?? '' });
  return {
    enabled: body.enabled,
    description: body.description,
    examples: lines(body.examples),
    triggers: lines(body.triggers),
    pairs: body.pairs.map((pair) => ({ entity: pair.entity, phrases: lines(pair.phrases) })),
    followups: body.followups.map((chip) => ({ ...chip })),
    templates: { vi: template('vi'), en: template('en') },
    maxSteps: String(body.maxSteps),
  };
}

export function fromSkillForm(form: SkillForm): SkillBody {
  const template = (lang: Lang) => ({ answer: form.templates[lang].answer, sources: form.templates[lang].sources, ...(form.templates[lang].empty.trim() ? { empty: form.templates[lang].empty } : {}) });
  return {
    enabled: form.enabled,
    description: form.description.trim(),
    examples: items(form.examples),
    triggers: items(form.triggers),
    pairs: form.pairs.map((pair) => ({ entity: pair.entity, phrases: items(pair.phrases) })),
    followups: form.followups.map((chip) => ({ vi: chip.vi.trim(), en: chip.en.trim() })),
    templates: { vi: template('vi'), en: template('en') },
    maxSteps: Number(form.maxSteps),
  };
}

// True when the draft differs from `base` in anything but `enabled`: editing text asks for a note and shows the eval warning, a switch does not (docs/02 §2.13.4).
export function changesText(base: ConfigBody, draft: ConfigBody, kind: ConfigKind): boolean {
  if (kind === 'prompt') return base !== draft;
  const rest = (body: SkillBody | ToolBody) => JSON.stringify({ ...body, enabled: undefined });
  return rest(base as SkillBody | ToolBody) !== rest(draft as SkillBody | ToolBody);
}

export const sameBody = (a: ConfigBody, b: ConfigBody) => JSON.stringify(a) === JSON.stringify(b);

// The text a version is compared as: a prompt as it is, a skill or a tool as pretty JSON, one field a line group.
export const bodyText = (body: ConfigBody) => (typeof body === 'string' ? body : JSON.stringify(body, null, 2));

export type DiffRow = { left: string | null; right: string | null; kind: 'same' | 'changed' | 'removed' | 'added' };

// Two texts line by line, side by side (longest common subsequence): a line only on the left is removed, only on the right added, and a removed line next to an added one is "changed".
// A text so long that the table would be big is shown without marks (the columns are still side by side).
export function diffRows(a: string, b: string): DiffRow[] {
  const left = a.split('\n');
  const right = b.split('\n');
  if (left.length * right.length > 4_000_000) return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => ({ left: left[i] ?? null, right: right[i] ?? null, kind: 'same' as const }));
  const table = Array.from({ length: left.length + 1 }, () => new Uint32Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i -= 1) for (let j = right.length - 1; j >= 0; j -= 1) table[i]![j] = left[i] === right[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const rows: DiffRow[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    for (let k = 0; k < Math.max(removed.length, added.length); k += 1) {
      const l = removed[k] ?? null;
      const r = added[k] ?? null;
      rows.push({ left: l, right: r, kind: l !== null && r !== null ? 'changed' : l !== null ? 'removed' : 'added' });
    }
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      flush();
      rows.push({ left: left[i]!, right: right[j]!, kind: 'same' });
      i += 1;
      j += 1;
    } else if (j >= right.length || (i < left.length && table[i + 1]![j]! >= table[i]![j + 1]!)) {
      removed.push(left[i]!);
      i += 1;
    } else {
      added.push(right[j]!);
      j += 1;
    }
  }
  flush();
  return rows;
}
