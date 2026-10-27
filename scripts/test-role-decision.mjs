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
  stdin: { contents: "export { starterRoles } from './src/shared/roles'; export { decideRole, interpretRoleReply } from './src/shared/roleDecision';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs',
});
const { starterRoles, decideRole, interpretRoleReply } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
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

console.log('PASS: role name, existing-role reuse, skill scope, and model reply checks.');
