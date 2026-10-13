import { contextBridge, ipcRenderer } from 'electron';
import type { AppEvent, RelayApi } from '../shared/types';

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const api: RelayApi = {
  saveMcpConnection: call('saveMcpConnection') as RelayApi['saveMcpConnection'],
  testMcpConnection: call('testMcpConnection') as RelayApi['testMcpConnection'],
  removeMcpConnection: call('removeMcpConnection') as RelayApi['removeMcpConnection'],
  setAgentMcpConnection: call('setAgentMcpConnection') as RelayApi['setAgentMcpConnection'],
  deleteRole: call('deleteRole') as RelayApi['deleteRole'],
  saveRole: call('saveRole') as RelayApi['saveRole'],
  assignRole: call('assignRole') as RelayApi['assignRole'],
  getState: call('getState') as RelayApi['getState'],
  createBot: call('createBot') as RelayApi['createBot'],
  updateBot: call('updateBot') as RelayApi['updateBot'],
  deleteBot: call('deleteBot') as RelayApi['deleteBot'],
  markRead: call('markRead') as RelayApi['markRead'],
  sendPrompt: call('sendPrompt') as RelayApi['sendPrompt'],
  interrupt: call('interrupt') as RelayApi['interrupt'],
  resetSession: call('resetSession') as RelayApi['resetSession'],
  startTask: call('startTask') as RelayApi['startTask'],
  switchTask: call('switchTask') as RelayApi['switchTask'],
  saveTaskContext: call('saveTaskContext') as RelayApi['saveTaskContext'],
  respondApproval: call('respondApproval') as RelayApi['respondApproval'],
  updateProvider: call('updateProvider') as RelayApi['updateProvider'],
  setProviderKey: call('setProviderKey') as RelayApi['setProviderKey'],
  testProvider: call('testProvider') as RelayApi['testProvider'],
  detectRuntimes: call('detectRuntimes') as RelayApi['detectRuntimes'],
  refreshAccounts: call('refreshAccounts') as RelayApi['refreshAccounts'],
  signInOpenAI: call('signInOpenAI') as RelayApi['signInOpenAI'],
  signOutOpenAI: call('signOutOpenAI') as RelayApi['signOutOpenAI'],
  updateSettings: call('updateSettings') as RelayApi['updateSettings'],
  chooseDirectory: call('chooseDirectory') as RelayApi['chooseDirectory'],
  getSkillCatalog: call('getSkillCatalog') as RelayApi['getSkillCatalog'],
  readSkill: call('readSkill') as RelayApi['readSkill'],
  installSkill: call('installSkill') as RelayApi['installSkill'],
  installSkillFromFolder: call('installSkillFromFolder') as RelayApi['installSkillFromFolder'],
  importLocalSkills: call('importLocalSkills') as RelayApi['importLocalSkills'],
  uninstallSkill: call('uninstallSkill') as RelayApi['uninstallSkill'],
  setAgentSkill: call('setAgentSkill') as RelayApi['setAgentSkill'],
  scoutSkills: call('scoutSkills') as RelayApi['scoutSkills'],
  acceptSkillSuggestion: call('acceptSkillSuggestion') as RelayApi['acceptSkillSuggestion'],
  dismissSkillSuggestion: call('dismissSkillSuggestion') as RelayApi['dismissSkillSuggestion'],
  approveSkillDraft: call('approveSkillDraft') as RelayApi['approveSkillDraft'],
  discardSkillDraft: call('discardSkillDraft') as RelayApi['discardSkillDraft'],
  addSkillSource: call('addSkillSource') as RelayApi['addSkillSource'],
  removeSkillSource: call('removeSkillSource') as RelayApi['removeSkillSource'],
  onEvent(listener) {
    const fn = (_e: unknown, event: AppEvent) => listener(event);
    ipcRenderer.on('event', fn);
    return () => ipcRenderer.removeListener('event', fn);
  },
};

contextBridge.exposeInMainWorld('relay', api);
