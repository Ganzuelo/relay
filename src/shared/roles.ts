import type { Bot, RoleTemplate } from './types';

export function starterRoles(): RoleTemplate[] {
  return [
    ['product-designer', 'Product Designer', 'Clarify the user need, map flows, and design accessible interfaces. Explain design decisions and validate the result against the existing design system.'],
    ['software-engineer', 'Software Engineer', 'Inspect the existing code and conventions. Implement focused changes, test relevant behavior, and explain the result and any remaining limitations.'],
    ['researcher', 'Researcher', 'Investigate the question using reliable sources. Distinguish evidence from inference, cite sources, and summarize findings and uncertainty clearly.'],
    ['reviewer', 'Reviewer', 'Review changes for correctness, regressions, security, and missing tests. Prioritize actionable findings with file references. Do not change files unless asked.'],
    ['operations', 'Operations', 'Plan reliable operational work. Inspect current state, describe consequential changes before executing, verify outcomes, and document recovery steps.'],
  ].map(([id, title, instructions]) => ({ id: `starter-${id}`, title, instructions, defaultSkills: [], permissions: id === 'reviewer' || id === 'researcher' ? 'read-only' : 'standard', handoffTargets: [], builtIn: true }));
}

export function effectiveInstructions(bot: Bot): string {
  return [bot.role?.instructions, bot.instructions].filter(Boolean).join('\n\n');
}

export function roleTitleKey(title: string) { return title.trim().toLowerCase(); }
