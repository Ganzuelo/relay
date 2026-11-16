// Role naming and skill scope, offline: no model and no Electron.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const dir = fs.mkdtempSync(path.join(scratch, 'role-decision-'));
await build({
  stdin: { contents: "export { starterRoles } from './src/shared/roles'; export { decideRole, interpretRoleReply, rankSkills } from './src/shared/roleDecision';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs',
});
const { starterRoles, decideRole, interpretRoleReply, rankSkills } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
const roles = starterRoles();
const skills = [
  { key: 'pr-review', name: 'pr-review', description: 'Review pull requests for regressions and missing tests' },
  { key: 'deploy', name: 'deploy', description: 'Deploy services and check production health' },
];

const review = decideRole({ description: 'Review pull requests for security issues and missing tests', roles, skills });
assert.equal(review.matchedRoleId, 'starter-reviewer');
assert.equal(review.title, 'Reviewer');
assert.equal(review.permissions, 'read-only');
assert.deepEqual(review.skills.map(skill => skill.key), ['pr-review']);

const designer = decideRole({ description: 'Design accessible checkout flows and explain the interface decisions', roles, skills });
assert.equal(designer.matchedRoleId, 'starter-product-designer');
assert.equal(designer.title, 'Product Designer');

const marketing = decideRole({ description: 'Design marketing sites for a concert', roles, skills: [] });
assert.equal(marketing.matchedRoleId, undefined);
assert.equal(marketing.title, 'Marketing Designer');
assert.equal(marketing.permissions, 'standard');
assert.match(marketing.instructions, /Design marketing sites for a concert/);

const support = decideRole({ description: 'Schedule social posts and reply to customer messages', roles, skills: [] });
assert.equal(support.title, 'Customer Support');
assert.equal(support.matchedRoleId, undefined);

const engineer = decideRole({ description: 'Write backend APIs in TypeScript', roles, skills: [] });
assert.equal(engineer.title, 'Backend Engineer');
assert.equal(engineer.permissions, 'standard');

const modeled = interpretRoleReply(
  '{"title":"Reviewer","instructions":"Look hard.","permissions":"standard","matchedRoleId":"starter-reviewer","skills":[{"key":"pr-review","reason":"Reviews changes"},{"key":"missing","reason":"no"}]}',
  { description: 'Review pull requests', roles, skills },
);
assert.equal(modeled.source, 'model');
assert.equal(modeled.matchedRoleId, 'starter-reviewer');
assert.equal(modeled.permissions, 'read-only');
assert.deepEqual(modeled.skills.map(skill => skill.key), ['pr-review']);

const renamed = interpretRoleReply(
  '{"title":"Security Reviewer","instructions":"Check security.","permissions":"standard","matchedRoleId":"starter-reviewer","skills":[]}',
  { description: 'Review security', roles, skills },
);
assert.equal(renamed.matchedRoleId, undefined);
assert.equal(renamed.title, 'Security Reviewer');
assert.equal(renamed.permissions, 'standard');

assert.equal(interpretRoleReply('not json', { description: 'Review pull requests', roles, skills: [] }), null);

const catalog = [
  { key: 'spreadsheets', name: 'Spreadsheets', description: 'Create spreadsheets from sales data, fix formulas, and write README-style documentation for workbook files and Word documents.' },
  { key: 'frontend-design', name: 'Frontend Design', description: 'Build polished web interfaces with accessible layouts, typography, color, and responsive behavior.' },
  { key: 'internal-comms', name: 'Internal Communications', description: 'Write weekly internal status updates for the team and internal newsletters about project progress.' },
  { key: 'web-testing', name: 'Web App Testing', description: 'Test frontend applications with Playwright, inspect browser behavior, and check regressions.' },
  { key: 'react-artifacts', name: 'React Artifacts Builder', description: 'Build interactive React artifacts with components, frontend layouts, and state management.' },
  { key: 'threat-model', name: 'Security Threat Model', description: 'Audit API security boundaries, identify vulnerabilities, and write a threat model with mitigations.' },
  { key: 'security-practices', name: 'Security Best Practices', description: 'Audit API implementations for security vulnerabilities and recommend secure coding practices.' },
  { key: 'pet-game', name: 'Pet Game', description: 'Create a virtual pet game for a customer, with animations and feeding mechanics.' },
  { key: 'figma-files', name: 'Figma File Creator', description: 'Create Figma files with component support and vector illustrations.' },
  { key: 'documents', name: 'Word Documents', description: 'Create and edit Word documents with headings, tables, and page layout verification.' },
];
const decide = description => decideRole({ description, roles, skills: catalog });
const keys = result => result.skills.map(skill => skill.key);
const unrelated = ['pet-game', 'figma-files'];
const typo = decide('Fix a typo in the README');
assert.deepEqual(keys(typo), []);
assert.equal(typo.permissions, 'standard');
assert.doesNotMatch(typo.title, /\bFix\b/i);
const titleWords = typo.title.toLowerCase().split(/\s+/);
assert.equal(new Set(titleWords).size, titleWords.length);
const billing = decide('Handle customer support tickets about billing');
assert.deepEqual(keys(billing), []);
assert.ok(['Support', 'Customer Support'].includes(billing.title));
const documents = decide('Create spreadsheets and Word documents from sales data');
assert.equal(documents.permissions, 'standard');
assert.doesNotMatch(documents.title, /\bCreate\b/i);
assert.ok(keys(documents).includes('spreadsheets'));
const analyst = decide('Analyze signup metrics and report weekly trends');
assert.equal(analyst.permissions, 'read-only');
const security = decide('Audit our API for security vulnerabilities and write a threat model');
assert.ok(keys(security).includes('threat-model'));
assert.ok(keys(security).includes('security-practices'));
assert.equal(security.permissions, 'read-only', 'an audit role stays read-only even when it also writes a report');
const fresh = description => decideRole({ description, roles: [], skills: [] });
assert.equal(fresh('Review pull requests and fix what you find').permissions, 'read-only');
assert.equal(fresh('Fix failing tests and review the result').permissions, 'standard', 'only a role that leads with review is locked');
assert.equal(fresh('Fix a typo in the README').permissions, 'standard');
const comms = decide('Write weekly internal status updates for the team');
assert.ok(keys(comms).includes('internal-comms'));
for (const result of [typo, billing, documents, analyst, security, comms]) {
  assert.ok(result.skills.length <= 3);
  assert.ok(!keys(result).some(key => unrelated.includes(key)));
}
const withDefault = decideRole({ description: 'Review API security vulnerabilities and write a threat model', skills: catalog,
  roles: roles.map(role => ({ ...role, defaultSkills: role.id === 'starter-reviewer' ? ['pet-game'] : [] })) });
assert.equal(withDefault.matchedRoleId, 'starter-reviewer');
assert.equal(withDefault.skills[0].key, 'pet-game');
assert.equal(withDefault.permissions, 'read-only');
assert.ok(withDefault.skills.length <= 4);
for (const verb of ['creating', 'writing', 'building', 'making', 'editing', 'fixing', 'implementing', 'generating', 'updating', 'deploying', 'drafting', 'fixes', 'created', 'edited']) {
  assert.equal(decideRole({ description: `Analyze metrics while ${verb} reports`, roles, skills: [] }).permissions, 'standard', verb);
}
assert.equal(decideRole({ description: 'Handle support', roles, skills: [] }).title, 'Support');
assert.equal(decideRole({ description: 'Create files', roles, skills: [] }).title, 'Specialist');
assert.deepEqual(keys(decide('Typography typography typography')), []);
const overlapping = Array.from({ length: 8 }, (_, i) => ({ key: `security-${i}`, name: `Security ${i}`, description: 'API security vulnerabilities and threat model' }));
assert.equal(decideRole({ description: 'Audit API security vulnerabilities', roles, skills: overlapping }).skills.length, 3);
const defaults = overlapping.slice(4).map(skill => skill.key);
const scoped = decideRole({ description: 'Review API security vulnerabilities', skills: overlapping,
  roles: roles.map(role => ({ ...role, defaultSkills: defaults })) });
assert.deepEqual(keys(scoped).slice(0, 4), defaults);
assert.equal(scoped.skills.length, 6);
const large = Array.from({ length: 60 }, (_, i) => ({ key: `skill-${i}`, name: `Skill ${i}`, description: 'Unrelated catalog entry' }));
large[50] = catalog[5]; large[55] = catalog[6];
const ranked = rankSkills('Audit our API for security vulnerabilities and write a threat model', large, 40);
assert.equal(ranked.length, 40);
assert.deepEqual(ranked.slice(0, 2).map(skill => skill.key), ['threat-model', 'security-practices']);
assert.deepEqual(ranked.slice(2), large.slice(0, 38));
assert.deepEqual(rankSkills('Fix a typo in the README', large, 40), large.slice(0, 40));

console.log('PASS: role name, existing-role reuse, skill scope, and model reply checks.');
