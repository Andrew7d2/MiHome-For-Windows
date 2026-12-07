import type { BrowserWindow, IpcMain } from 'electron';
import { IPC_REQUEST, type IpcArgs, type IpcMethod, type IpcResult } from '../shared/ipc';
import { HOME_ACTIONS } from '../shared/home-actions';
import { allowIpcSource } from './window-permissions';

interface IpcSource {
  url: string;
  expectedUrl: string;
  owned: boolean;
  mainFrame: boolean;
  role: 'main' | 'tray';
  visible: boolean;
}

interface IpcContext extends IpcSource {
  window: BrowserWindow;
}

type Handlers<C> = {
  [M in IpcMethod]: (context: C, ...args: IpcArgs<M>) => IpcResult<M> | Promise<IpcResult<M>>;
};

type Check = (value: unknown) => boolean;
const id: Check = (value) => typeof value === 'string' && value.length > 0 && value.length <= 200;
const text: Check = (value) => typeof value === 'string';
const flag: Check = (value) => typeof value === 'boolean';
const number: Check = (value) => typeof value === 'number' && Number.isFinite(value);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const oneOf =
  (...values: readonly string[]): Check =>
  (value) =>
    typeof value === 'string' && values.includes(value);

const lens = optional(oneOf('primary', 'secondary'));
const methods = {
  releaseUpdate: [],
  openReleaseUpdate: [],
  cameraCapabilities: [id],
  dataFile: [oneOf('environment', 'energy', 'backup-history', 'restore-history'), optional(number)],
  diagnostics: [id],
  exportDiagnostics: [id],
  bootstrap: [],
  refresh: [],
  selectHome: [id],
  setDemo: [flag],
  loginStart: [],
  loginPoll: [id],
  logout: [],
  accounts: [],
  switchAccount: [id],
  forgetAccount: [id],
  runHomeAction: [oneOf(...Object.keys(HOME_ACTIONS)), optional(id)],
  getDevice: [id],
  deviceHistory: [id, number],
  speakerMusic: [id, optional(id), optional(number)],
  playSpeakerMusic: [id, record],
  setSpeakerMode: [id, oneOf('list', 'single', 'shuffle')],
  seekSpeaker: [id, number, id],
  securityCameras: [],
  startCamera: [id, oneOf('sd', 'hd', 'full'), lens, optional(id)],
  moveCamera: [id, oneOf('left', 'right', 'up', 'down', 'stop', 'home')],
  cancelCamera: [id, lens],
  stopCamera: [id],
  configureCameraNetwork: [id, oneOf('allow', 'remove')],
  setProperty: [
    (value: unknown) =>
      record(value) &&
      id(value.did) &&
      number(value.siid) &&
      number(value.piid) &&
      Object.hasOwn(value, 'value'),
  ],
  invokeAction: [id, number, number, Array.isArray],
  startWasherDraft: [id, record],
  runScene: [id],
  sendVoice: [id, text],
  saveSettings: [record, optional(record), optional(text)],
  backup: [],
  restore: [],
  history: [number],
  energyHistory: [number],
  messages: [],
  weatherCities: [text],
  weather: [record, optional(flag)],
  selectWeatherCity: [record],
  minimize: [],
  close: [],
  showMain: [],
  setTrayExpanded: [flag],
} satisfies Record<IpcMethod, Check[]>;

const isMethod = (value: unknown): value is IpcMethod =>
  typeof value === 'string' && Object.hasOwn(methods, value);

function publicError(error: unknown): Error {
  const message = error instanceof Error ? error.message : '';
  return new Error(
    /^[\u3400-\u9fff]/.test(message) &&
      !/[\r\n]|[a-z]:[\\/]|(?:cookie|token|password|pass_o|ssecurity|authorization)\s*[:=]/i.test(
        message,
      )
      ? message
      : '操作失败，请刷新后重试。',
  );
}

export async function dispatchIpc<C extends IpcSource>(
  handlers: Partial<Handlers<C>>,
  context: C,
  method: unknown,
  args: unknown,
): Promise<unknown> {
  if (!allowIpcSource(context.url, context.expectedUrl, context.owned, context.mainFrame))
    throw new Error('请求无效');
  if (!isMethod(method) || !handlers[method]) throw new Error('功能不可用');
  if (method === 'setTrayExpanded' && context.role !== 'tray') throw new Error('功能不可用');
  if (method === 'configureCameraNetwork' && !context.visible)
    throw new Error('摄像头网络授权请求无效。');
  const checks = methods[method];
  if (
    !Array.isArray(args) ||
    args.length > checks.length ||
    checks.some((check, i) => !check(args[i]))
  )
    throw new Error('请求参数无效');
  try {
    // The method's tuple is checked above. Business validators still decide which values are allowed.
    const handler = handlers[method];
    return await handler(context, ...(args as never[]));
  } catch (error) {
    throw publicError(error);
  }
}

export function registerIpc(
  target: IpcMain,
  windowFor: (
    id: number,
  ) => { window: BrowserWindow; role: IpcSource['role']; expectedUrl: string } | undefined,
  handlers: Handlers<IpcContext>,
): void {
  target.handle(IPC_REQUEST, (event, method: unknown, args: unknown) => {
    const owned = windowFor(event.sender.id);
    if (!owned || owned.window.webContents !== event.sender) throw new Error('请求无效');
    return dispatchIpc(
      handlers,
      {
        ...owned,
        owned: true,
        url: event.senderFrame?.url ?? '',
        mainFrame: !!event.senderFrame && event.senderFrame === event.sender.mainFrame,
        visible: owned.window.isVisible() && !owned.window.isMinimized(),
      },
      method,
      args,
    );
  });
}
