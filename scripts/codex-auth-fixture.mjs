// Auth boundary for actual-adapter tests. Never reads real account files or starts a real model request.
import path from 'node:path';
export function codexAuthFixture(directory) {
  globalThis.__codexCredentials = { registrationId: 'fixture-account', generation: 1, accessToken: 'synthetic-fixture-token', home: path.join(directory, 'private-codex') };
  return { name: 'relay-chatgpt-fixture', setup(b) {
    b.onResolve({ filter: /codexLaunch\.ts$/, namespace: 'relay-auth-fixture' }, () => ({ path: path.resolve('src/main/codexLaunch.ts'), namespace: 'file' }));
    b.onResolve({ filter: /chatgptTransport\.ts$/, namespace: 'relay-auth-fixture' }, () => ({ path: path.resolve('src/main/chatgptTransport.ts'), namespace: 'file' }));
    b.onResolve({ filter: /^\.\.\/chatgptTransport$/ }, () => ({ path: 'transport', namespace: 'relay-auth-fixture' }));
    b.onResolve({ filter: /^\.\.\/openaiAccounts$/ }, () => ({ path: 'auth', namespace: 'relay-auth-fixture' }));
    b.onResolve({ filter: /^\.\.\/codexLaunch$/ }, () => ({ path: 'launch', namespace: 'relay-auth-fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'relay-auth-fixture' }, a => ({ contents: a.path === 'auth'
      ? `export const openAIAccounts=()=>({ credentials:async (expected,rejectedGeneration)=>{await globalThis.__codexBeforeCredentials?.(expected,rejectedGeneration);if(expected && expected!==globalThis.__codexCredentials.registrationId)throw Error('Account changed');return {...globalThis.__codexCredentials}}, models:async()=>[] });`
      : a.path === 'transport' ? `import {startChatGPTTransport as start} from ${JSON.stringify(path.resolve('src/main/chatgptTransport.ts'))}; export const startChatGPTTransport=options=>start({...options,fetch:async(...args)=>{if(!globalThis.__codexUpstreamFetch)throw Error('No synthetic upstream configured');return globalThis.__codexUpstreamFetch(...args)}});`
      : `export {codexLaunch} from ${JSON.stringify(path.resolve('src/main/codexLaunch.ts'))}; export const codexExecutable=()=>'/fixture/codex';`, loader: 'js' }));
  } };
}
