import type { Bot, RoleTemplate } from './types';

/** id, title, instructions, responsibilities, hands off. */
const STARTERS: [string, string, string, string, string][] = [
  ['product-designer', 'Product Designer', 'Clarify the user need, map flows, and design accessible interfaces. Explain design decisions and validate the result against the existing design system.',
    'User flows, interaction and visual design, mockups and prototypes, design-system decisions, and design review.',
    'Production code and integration go to engineering; marketing copy and positioning go to marketing.'],
  ['software-engineer', 'Software Engineer', 'Inspect the existing code and conventions. Implement focused changes, test relevant behavior, and explain the result and any remaining limitations.',
    'Production code, integration, dependencies and build configuration, automated tests, and technical verification.',
    'Product requirements, copy and design decisions: build what is agreed and send open questions to whoever owns them.'],
  ['researcher', 'Researcher', 'Investigate the question using reliable sources. Distinguish evidence from inference, cite sources, and summarize findings and uncertainty clearly.',
    'Investigation, source gathering, comparisons, and evidence-backed findings.',
    'Implementation and final copy go to the roles that own them.'],
  ['reviewer', 'Reviewer', 'Review changes for correctness, regressions, security, and missing tests. Prioritize actionable findings with file references. Do not change files unless asked.',
    'Reviewing changes for correctness, regressions, security and missing tests, and reporting findings.',
    'Fixes go back to the owner of the change unless the user asks the reviewer to make them.'],
  ['operations', 'Operations', 'Plan reliable operational work. Inspect current state, describe consequential changes before executing, verify outcomes, and document recovery steps.',
    'Environments, deployment, infrastructure, monitoring, and operational runbooks.',
    'Feature code goes to engineering; product decisions go to their owners.'],
];

export function starterRoles(): RoleTemplate[] {
  return STARTERS.map(([id, title, instructions, responsibilities, handsOff]) => ({ id: `starter-${id}`, title, instructions, responsibilities, handsOff,
    defaultSkills: [], permissions: id === 'reviewer' || id === 'researcher' ? 'read-only' : 'standard', handoffTargets: [], builtIn: true }));
}

export function effectiveInstructions(bot: Bot): string {
  return [bot.role?.instructions, bot.instructions].filter(Boolean).join('\n\n');
}

export function roleTitleKey(title: string) { return title.trim().toLowerCase(); }

/**
 * A role's responsibilities and hand-offs. Agents keep the role snapshot they were given, so a built-in role saved
 * before these fields existed reads them from the current built-in; other older or custom roles have none and are
 * judged by title and instructions.
 */
export function roleScope(role: Pick<RoleTemplate, 'id' | 'responsibilities' | 'handsOff' | 'builtIn'> | undefined): { responsibilities?: string; handsOff?: string } {
  if (!role) return {};
  const starter = role.builtIn ? starterRoles().find(r => r.id === role.id) : undefined;
  return {
    responsibilities: role.responsibilities?.trim() || starter?.responsibilities || undefined,
    handsOff: role.handsOff?.trim() || starter?.handsOff || undefined,
  };
}
