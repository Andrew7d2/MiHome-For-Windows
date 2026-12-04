import { contextBridge, ipcRenderer } from 'electron';
import type { Bridge, Snapshot } from '../shared/types';
import { errorMessage } from '../shared/errors';
const invoke = async (method: string, ...args: unknown[]) => {
  try {
    return await ipcRenderer.invoke('mihome', method, args);
  } catch (error) {
    throw new Error(errorMessage(error));
  }
};
const bridge: Bridge = {
  releaseUpdate: () => invoke('releaseUpdate'),
  openReleaseUpdate: () => invoke('openReleaseUpdate'),
  cameraCapabilities: (did) => invoke('cameraCapabilities', did),
  dataFile: (operation, days) => invoke('dataFile', operation, days),
  diagnostics: (did) => invoke('diagnostics', did),
  exportDiagnostics: (did) => invoke('exportDiagnostics', did),
  bootstrap: () => invoke('bootstrap'),
  refresh: () => invoke('refresh'),
  selectHome: (id) => invoke('selectHome', id),
  setDemo: (enabled) => invoke('setDemo', enabled),
  loginStart: () => invoke('loginStart'),
  loginPoll: (id) => invoke('loginPoll', id),
  logout: () => invoke('logout'),
  accounts: () => invoke('accounts'),
  switchAccount: (id) => invoke('switchAccount', id),
  forgetAccount: (id) => invoke('forgetAccount', id),
  runHomeAction: (action, sceneId) => invoke('runHomeAction', action, sceneId),
  getDevice: (did) => invoke('getDevice', did),
  deviceHistory: (did, days) => invoke('deviceHistory', did, days),
  speakerMusic: (did, listId, offset) => invoke('speakerMusic', did, listId, offset),
  playSpeakerMusic: (did, selection) => invoke('playSpeakerMusic', did, selection),
  setSpeakerMode: (did, mode) => invoke('setSpeakerMode', did, mode),
  seekSpeaker: (did, position, trackId) => invoke('seekSpeaker', did, position, trackId),
  securityCameras: () => invoke('securityCameras'),
  startCamera: (did, quality, lens, homeId) => invoke('startCamera', did, quality, lens, homeId),
  moveCamera: (id, direction) => invoke('moveCamera', id, direction),
  cancelCamera: (did, lens) => invoke('cancelCamera', did, lens),
  stopCamera: (id) => invoke('stopCamera', id),
  configureCameraNetwork: (did, mode) => invoke('configureCameraNetwork', did, mode),
  setProperty: (request) => invoke('setProperty', request),
  invokeAction: (did, siid, aiid, input) => invoke('invokeAction', did, siid, aiid, input),
  startWasherDraft: (did, draft) => invoke('startWasherDraft', did, draft),
  runScene: (id) => invoke('runScene', id),
  sendVoice: (did, text) => invoke('sendVoice', did, text),
  saveSettings: (settings, base, scope) => invoke('saveSettings', settings, base, scope),
  backup: () => invoke('backup'),
  restore: () => invoke('restore'),
  history: (days) => invoke('history', days),
  energyHistory: (days) => invoke('energyHistory', days),
  messages: () => invoke('messages'),
  weatherCities: (query) => invoke('weatherCities', query),
  weather: (location, force) => invoke('weather', location, force),
  selectWeatherCity: (location) => invoke('selectWeatherCity', location),
  minimize: () => {
    void invoke('minimize');
  },
  close: () => {
    void invoke('close');
  },
  showMain: () => {
    void invoke('showMain');
  },
  setTrayExpanded: (expanded) => invoke('setTrayExpanded', expanded),
  onOpenMessages: (fn) => {
    const listener = () => fn();
    ipcRenderer.on('open-messages', listener);
    return () => ipcRenderer.removeListener('open-messages', listener);
  },
  onWindowHidden: (fn) => {
    const listener = () => fn();
    ipcRenderer.on('window-hidden', listener);
    return () => ipcRenderer.removeListener('window-hidden', listener);
  },
  onSnapshot: (fn) => {
    const listener = (_event: unknown, s: Snapshot) => fn(s);
    ipcRenderer.on('snapshot', listener);
    return () => ipcRenderer.removeListener('snapshot', listener);
  },
};
contextBridge.exposeInMainWorld('mihome', bridge);
