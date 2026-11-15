// Keep visible control implementations inside the shared shadcn component boundary.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'src/app');
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const file = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(file) : [file];
});
const violations = [];
for (const file of walk(app).filter(file => file.endsWith('.tsx') && !file.startsWith(path.join(app, 'components/ui') + path.sep))) {
  const source = fs.readFileSync(file, 'utf8');
  const relative = path.relative(root, file);
  for (const match of source.matchAll(/<(button|select|textarea|details|summary|datalist)\b/g)) violations.push(`${relative}: native ${match[1]}`);
  for (const match of source.matchAll(/<input\b[\s\S]*?\/>/g)) {
    if (!/type="file"/.test(match[0]) || !/\bhidden\b/.test(match[0])) violations.push(`${relative}: visible native input`);
  }
  if (/from ['"]@radix-ui\//.test(source)) violations.push(`${relative}: import the shared shadcn component instead of a raw primitive`);
}
assert.deepEqual(violations, [], violations.join('\n'));
assert.match(fs.readFileSync(path.join(app, 'DESIGN.md'), 'utf8'), /shadcn\/ui exclusively/);
console.log('UI component boundary passed: all visible controls use shared shadcn components.');
