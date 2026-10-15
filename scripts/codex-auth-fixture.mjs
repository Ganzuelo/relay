// Auth boundary for actual-adapter tests. Never reads real account files or starts a real model request.
import path from 'node:path';
export function codexAuthFixture(directory) {
  globalThis.__codexCredentials = { registrationId: 'fixture-account', generation: 1, accessToken: 'synthetic-fixture-token', home: path.join(directory, 'private-codex') };
  return { name: 'relay-chatgpt-fixture', setup(b) {
    b.onResolve({ filter: /codexLaunch\.ts$/, namespace: 'relay-auth-fixture' }, () => ({ path: path.resolve('src/main/codexLaunch.ts'), namespace: 'file' }));
    b.onResolve({ filter: /^\.\.\/openaiAccounts$/ }, () => ({ path: 'auth', namespace: 'relay-auth-fixture' }));
    b.onResolve({ filter: /^\.\.\/codexLaunch$/ }, () => ({ path: 'launch', namespace: 'relay-auth-fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'relay-auth-fixture' }, a => ({ contents: a.path === 'auth'
      ? `export const openAIAccounts=()=>({ credentials:async expected=>{if(expected && expected!==globalThis.__codexCredentials.registrationId)throw Error('Account changed');return {...globalThis.__codexCredentials}}, models:async()=>[] });`
      : `export {codexLaunch} from ${JSON.stringify(path.resolve('src/main/codexLaunch.ts'))}; export const codexExecutable=()=>'/fixture/codex';`, loader: 'js' }));
  } };
}
