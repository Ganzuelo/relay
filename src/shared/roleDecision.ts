// Turns "what will this agent work on?" into a role name and a small skill scope.
// A connected model can answer the same shape; this module checks that reply and decides locally when it can't.
import type { PermissionMode, RoleDecision, RoleDecisionRequest, RoleSkillChoice } from './types';
import { roleTitleKey } from './roles';

const SCOPE = 6;
const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'to', 'for', 'of', 'in', 'on', 'with', 'my', 'our', 'your', 'it', 'its', 'this', 'that', 'will', 'be', 'is', 'are', 'as', 'at', 'by', 'from', 'into', 'about', 'when', 'while', 'their', 'them', 'they', 'you', 'we', 'do', 'does', 'doing', 'work', 'working', 'help', 'helps', 'agent', 'just', 'also', 'can', 'should', 'would', 'need', 'needs', 'using', 'use', 'used', 'new', 'some', 'any']);
const FILLER = new Set(['site', 'app', 'thing', 'task', 'project', 'stuff', 'page', 'feature', 'general', 'file', 'files']);
const GENERIC = ['fix', 'fixes', 'build', 'create', 'write', 'make', 'making', 'add', 'update', 'handle', 'run', 'running', 'use', 'check', 'manage', 'help', 'improve', 'change'];
const CHANGES = ['create', 'write', 'build', 'make', 'making', 'edit', 'fix', 'fixes', 'implement', 'generate', 'update', 'deploy', 'draft'];

interface Kind { roots: string[]; noun: string; permissions: PermissionMode; /** Stays read-only even when the description names a change, such as "audit X and write a report". */ locked?: boolean }
const KINDS: Kind[] = [
  { roots: ['design', 'figma', 'interface'], noun: 'Designer', permissions: 'standard' },
  { roots: ['review', 'audit'], noun: 'Reviewer', permissions: 'read-only', locked: true },
  { roots: ['research', 'investigat'], noun: 'Researcher', permissions: 'read-only' },
  { roots: ['test', 'qa'], noun: 'Tester', permissions: 'standard' },
  { roots: ['deploy', 'infra', 'incident', 'operat'], noun: 'Operations', permissions: 'standard' },
  { roots: ['code', 'implement', 'engineer', 'develop', 'program', 'debug', 'backend', 'frontend', 'api'], noun: 'Engineer', permissions: 'standard' },
  { roots: ['writ', 'draft', 'copywrit'], noun: 'Writer', permissions: 'standard' },
  { roots: ['support', 'customer', 'ticket'], noun: 'Support', permissions: 'standard' },
  { roots: ['analy', 'metric', 'dataset'], noun: 'Analyst', permissions: 'read-only' },
  { roots: ['product', 'roadmap', 'spec', 'specif'], noun: 'Product', permissions: 'standard' },
];
/** Roots that name the activity. A separate noun root, such as "customer" or "backend", becomes the subject of the title. */
const ACTION = new Set(['design', 'figma', 'interface', 'review', 'audit', 'research', 'investigat', 'test', 'qa', 'deploy', 'infra', 'incident', 'operat', 'code', 'implement', 'engineer', 'develop', 'program', 'debug', 'writ', 'draft', 'copywrit', 'analy', 'metric', 'dataset', 'product', 'roadmap', 'spec', 'specif']);

function stem(word: string): string {
  // Keep "engineer" intact: stripping "er" would leave "engine".
  if (word.length > 5 && word.endsWith('ers') && !word.endsWith('eers')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('er') && !word.endsWith('eer')) return word.slice(0, -2);
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9+#.\s-]/g, ' ').split(/[\s./+-]+/)
    .filter(token => token.length > 2 && !STOP.has(token) && !STOP.has(stem(token)));
}

function hit(token: string, root: string): boolean {
  const left = stem(token);
  const right = stem(root);
  if (left === right) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  // A short word only counts as the start of a longer one when little follows it: "writ" matches "written",
  // but "typo" does not match "typography".
  return longer.startsWith(shorter) && (shorter.length >= 5 || (shorter.length === 4 && longer.length - shorter.length <= 3));
}

function tokenHits(needles: string[], hay: string[]): number {
  const seen = new Set<string>();
  for (const needle of needles) {
    if (!hay.some(item => hit(needle, item))) continue;
    seen.add(stem(needle));
  }
  return seen.size;
}

function label(word: string): string {
  if (word === 'api' || word === 'qa' || word === 'ui' || word === 'ux') return word.toUpperCase();
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function instructionsFor(description: string): string {
  const job = description.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '');
  const sentence = job.charAt(0).toUpperCase() + job.slice(1);
  return `Focus on this work: ${sentence}. Stay within it, explain what you assumed, and check before taking on something outside it.`.slice(0, 1500);
}

function scoreRole(role: RoleDecisionRequest['roles'][number], desc: string[]): number {
  const title = tokens(role.title);
  const titleHits = tokenHits(title, desc);
  if (!titleHits) return 0;
  const perfect = titleHits === title.length;
  const score = (perfect ? 100 : 0) + titleHits * 3 + tokenHits(tokens(role.instructions), desc);
  return perfect || score >= 6 ? score : 0;
}

function kindHits(desc: string[], kind: Kind): number {
  return kind.roots.filter(root => desc.some(token => hit(token, root))).length;
}

/** True when a locked kind's word is the first activity the description names: "Audit X and write a report", not "Fix X and review it". */
function leadsWith(desc: string[], kind: Kind): boolean {
  if (!kind.locked) return false;
  const first = desc.find(token => CHANGES.some(root => hit(token, root)) || KINDS.some(k => k.roots.some(root => ACTION.has(root) && hit(token, root))));
  return !!first && kind.roots.some(root => hit(first, root));
}

function subjectWord(desc: string[], kind: Kind): string | undefined {
  const acceptable = (token: string) => !GENERIC.some(root => hit(token, root)) && !hit(token, kind.noun.toLowerCase());
  const topical = kind.roots.find(root => !ACTION.has(root) && acceptable(root) && desc.some(token => hit(token, root)));
  if (topical) return topical;
  return desc.find(token => acceptable(token) && !FILLER.has(token) && !FILLER.has(stem(token)) && !KINDS.some(k => k.roots.some(root => hit(token, root))));
}

function reasonFor(skill: { name: string; description: string }, desc: string[]): string {
  const hay = tokens(`${skill.name} ${skill.description}`);
  const shared = desc.filter(token => hay.some(item => hit(token, item))).slice(0, 3);
  return shared.length ? `Covers ${shared.join(', ')}.` : 'Fits this work.';
}

function specificWords(desc: string[]) {
  return desc.filter(token => !FILLER.has(token) && !FILLER.has(stem(token)) && !GENERIC.some(root => hit(token, root)));
}

function scoreSkills(skills: RoleDecisionRequest['skills'], desc: string[], titleTokens: string[] = [], minHits = 2) {
  const specific = specificWords(desc);
  return skills.map(skill => {
    const hay = tokens(`${skill.name} ${skill.description}`);
    return { skill, score: tokenHits(specific, hay), titleScore: tokenHits(titleTokens, hay) };
  }).filter(row => row.score >= minHits)
    .sort((a, b) => b.score - a.score || b.titleScore - a.titleScore || a.skill.name.localeCompare(b.skill.name));
}

/** Puts relevant skills first, then fills the prompt budget in catalog order. */
export function rankSkills(description: string, skills: RoleDecisionRequest['skills'], limit: number): RoleDecisionRequest['skills'] {
  const ranked = scoreSkills(skills, tokens(description)).map(({ skill }) => skill);
  const scored = new Set(ranked);
  return [...ranked, ...skills.filter(skill => !scored.has(skill))].slice(0, Math.max(0, limit));
}

/** Returns only skills that match the specific words in the text, best first. */
export function matchSkills(description: string, skills: RoleDecisionRequest['skills'], limit: number): RoleDecisionRequest['skills'] {
  const desc = tokens(description);
  const count = new Set(specificWords(desc).map(stem)).size;
  return count ? scoreSkills(skills, desc, [], Math.min(2, count)).slice(0, Math.max(0, limit)).map(({ skill }) => skill) : [];
}

function chooseSkills(skills: RoleDecisionRequest['skills'], desc: string[], titleTokens: string[], defaults: string[]): RoleSkillChoice[] {
  const included = defaults.flatMap(id => {
    const skill = skills.find(s => s.key === id);
    return skill ? [{ ...skill, reason: 'Included with this role.' }] : [];
  });
  const ranked = scoreSkills(skills, desc, titleTokens).filter(row => !included.some(s => s.key === row.skill.key));
  const extras = ranked.slice(0, Math.min(3, Math.max(0, SCOPE - included.length))).map(({ skill }) => ({ ...skill, reason: reasonFor(skill, desc) }));
  return [...included, ...extras].slice(0, SCOPE);
}

/** Picks an existing role when the description clearly fits one, otherwise names a new role and the skills that overlap the work. */
export function decideRole(input: RoleDecisionRequest): RoleDecision {
  const description = input.description.trim().replace(/\s+/g, ' ');
  const desc = tokens(description);
  let best: { role: RoleDecisionRequest['roles'][number]; score: number } | undefined;
  for (const role of input.roles) {
    const score = scoreRole(role, desc);
    if (score > 0 && (!best || score > best.score)) best = { role, score };
  }
  if (best) {
    return {
      title: best.role.title, instructions: best.role.instructions, permissions: best.role.permissions,
      matchedRoleId: best.role.id, source: 'library', skills: chooseSkills(input.skills, desc, tokens(best.role.title), best.role.defaultSkills),
    };
  }
  const ranked = KINDS.map(kind => ({ kind, hits: kindHits(desc, kind) })).sort((a, b) => b.hits - a.hits);
  const chosen: Kind = ranked[0]?.hits ? ranked[0].kind : { roots: [], noun: 'Specialist', permissions: 'standard' };
  const subject = subjectWord(desc, chosen);
  const title = [...(subject ? [label(subject)] : []), chosen.noun].join(' ').slice(0, 80);
  return {
    title, instructions: instructionsFor(description), permissions: !leadsWith(desc, chosen) && desc.some(token => CHANGES.some(root => hit(token, root))) ? 'standard' : chosen.permissions, source: 'library',
    skills: chooseSkills(input.skills, desc, tokens(title), []),
  };
}

function jsonObject(reply: string): Record<string, unknown> | null {
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1];
  const raw = fenced ?? reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1);
  if (!raw.trim()) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '';
}

/** Validates a model reply against the roles and skills it was shown. Returns null when the reply isn't usable. */
export function interpretRoleReply(reply: string, input: RoleDecisionRequest): RoleDecision | null {
  const raw = jsonObject(reply);
  if (!raw) return null;
  let matched = input.roles.find(role => role.id === raw.matchedRoleId);
  let title = text(raw.title, 80);
  if (matched && title && roleTitleKey(matched.title) !== roleTitleKey(title)) matched = undefined;
  if (matched) title = matched.title;
  if (!title) return null;
  const permissions: PermissionMode = matched?.permissions ?? (raw.permissions === 'read-only' ? 'read-only' : 'standard');
  const instructions = text(raw.instructions, 2000) || matched?.instructions || instructionsFor(input.description);
  const picked: RoleSkillChoice[] = [];
  const listed = Array.isArray(raw.skills) ? raw.skills : [];
  for (const item of listed) {
    if (picked.length >= SCOPE) break;
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const key = text(record.key, 200);
    const skill = input.skills.find(s => s.key === key);
    if (!skill || picked.some(s => s.key === key)) continue;
    picked.push({ key, name: skill.name, description: skill.description, reason: text(record.reason, 200) || 'Fits this work.' });
  }
  if (!matched) return { title, instructions, permissions, source: 'model', skills: picked };
  const defaults = matched.defaultSkills.flatMap(id => {
    const skill = input.skills.find(s => s.key === id);
    return skill ? [{ key: skill.key, name: skill.name, description: skill.description, reason: 'Included with this role.' }] : [];
  });
  const extras = picked.filter(skill => !defaults.some(item => item.key === skill.key));
  return { title, instructions, permissions, matchedRoleId: matched.id, source: 'model', skills: [...defaults, ...extras].slice(0, SCOPE) };
}

export function roleDecisionPrompt(input: RoleDecisionRequest): string {
  const roles = input.roles.map(role => `${role.id} | ${role.title} | ${role.permissions} | ${role.instructions.replace(/\s+/g, ' ').slice(0, 180)}`);
  const skills = input.skills.map(skill => `${skill.key} | ${skill.name} | ${skill.description.replace(/\s+/g, ' ').slice(0, 160)}`);
  return [
    'Name a role for a new AI agent and choose the skills in its scope.',
    'The user says the agent will work on:',
    '"""',
    input.description,
    '"""',
    '',
    'Existing roles (id | title | permissions | instructions):',
    roles.join('\n') || '(none)',
    '',
    'Skills (key | name | description):',
    skills.join('\n') || '(none)',
    '',
    'Prefer an existing role when it already fits, and return its id as matchedRoleId with that role\'s title. Otherwise invent a specific title of two to four words and set matchedRoleId to null.',
    `Pick at most ${SCOPE} skills this role would actually use. Use only keys from the list. Fewer well-chosen skills are better than a loose set.`,
    'Write instructions to the agent in the second person, specific to the description, under 600 characters.',
    'permissions is "read-only" when the work should not change anything, otherwise "standard".',
    'Reply with only a JSON object, no prose:',
    '{"title":"...","instructions":"...","permissions":"standard","matchedRoleId":null,"skills":[{"key":"...","reason":"one short sentence"}]}',
  ].join('\n');
}
