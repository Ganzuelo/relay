// Offline discovery/routing regression test: isolated profile, no vendor requests or prompts.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch/models-unit-'));
globalThis.__modelsProfile = dir;
globalThis.__modelsCalls = [];
globalThis.__modelsFail = false;
const stub = `
const run=async()=>{throw Error('Discovery must never run a prompt')};
const native=kind=>({run,listModels:async()=>{globalThis.__modelsCalls.push(kind);if(globalThis.__modelsFail)throw Error('Offline discovery failure');return [{value:kind+'-model',label:kind+' model'},{value:kind+'-model',label:kind+' model'}]}});
const provider=kind=>({run,test:async()=>{globalThis.__modelsCalls.push(kind+'-api');return {ok:true,models:[kind+'-api-model']}}});
export const codexAdapter=native('codex'),codexChatAdapter=codexAdapter,claudeCodeAdapter=native('claude'),claudeChatAdapter=claudeCodeAdapter;
export const anthropicAdapter=provider('anthropic'),openaiAdapter=provider('openai'),xaiAdapter=provider('xai'),museAdapter=provider('muse');
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex,readOpenAIAccount=async()=>({signedIn:true}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};
`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, () => ({ path: 'adapters', namespace: 'offline' }));
    b.onLoad({ filter: /.*/, namespace: 'offline' }, args => ({ contents: args.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__modelsProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};' : stub, loader: 'js' }));
  } }],
});
const { Coordinator } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
const coordinator = new Coordinator(() => {});
const stateBefore = JSON.stringify(coordinator.state);
for (const [runtime, route] of [['codex', 'codex'], ['claude-code', 'claude'], ['openai', 'codex'], ['anthropic', 'claude']]) {
  const result = await coordinator.listModels(runtime);
  assert.equal(result.ok, true);
  assert.equal(result.models.length, 1, 'Catalog duplicates are removed');
  assert.equal(result.models[0].value, route + '-model');
  assert.equal(globalThis.__modelsCalls.at(-1), route);
}
assert.equal(JSON.stringify(coordinator.state), stateBefore, 'Discovery must not mutate providers, agents, or sessions');
console.log('ok - native/account routing, deduplication, no state mutation');
for (const kind of ['openai', 'anthropic']) {
  coordinator.state.providers[kind].authMode = 'apiKey';
  const result = await coordinator.listModels(kind);
  assert.equal(result.models[0].value, kind + '-api-model');
  assert.equal(globalThis.__modelsCalls.at(-1), kind + '-api');
}
console.log('ok - API-key routing');
const callsBefore = globalThis.__modelsCalls.length;
for (const kind of ['xai', 'muse', 'unknown', '__proto__']) assert.equal((await coordinator.listModels(kind)).ok, false);
assert.equal(globalThis.__modelsCalls.length, callsBefore);
globalThis.__modelsFail = true;
assert.deepEqual(await coordinator.listModels('codex'), { ok: false, models: [], detail: 'Offline discovery failure' });
console.log('ok - unsupported runtimes and discovery failure');
const agent = coordinator.createBot({ runtime: 'codex' });
coordinator.updateBot(agent.id, { model: 'codex-model' });
coordinator.updateBot(agent.id, { runtime: 'claude-code' });
assert.equal(agent.model, undefined);
coordinator.updateBot(agent.id, { runtime: 'codex', model: 'explicit-new-model' });
assert.equal(agent.model, 'explicit-new-model');
console.log('ok - runtime switch clears old model and preserves explicit new selection');
