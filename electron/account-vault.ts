import { UserVisibleError } from '../shared/errors';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { validateSession, type AuthSession } from './protocol';
import type { Store } from './store';

interface SavedAccount {
  id: string;
  name: string;
  lastUsed: number;
}
export interface AccountCipher {
  available: () => boolean;
  encrypt: (plaintext: string) => Buffer;
  decrypt: (ciphertext: Buffer) => string;
}
interface SavedSession extends SavedAccount {
  session: AuthSession;
}
const FILE = 'account-sessions.bin';
const MAX_ACCOUNTS = 8;
const MAX_PLAINTEXT_BYTES = 1_000_000;
const MAX_FILE_BYTES = 2_000_000;
const INVALID = '保存的账号会话已损坏，原文件已保留，请重新扫码登录或移除损坏的会话文件。';
const UNAVAILABLE = '系统凭据加密暂不可用，无法读取或保存账号会话，请稍后重试。';

function accountId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 200 ||
    value.trim() !== value ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    throw new UserVisibleError('账号标识无效');
  return value;
}

function sessionValue(value: unknown): AuthSession {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new UserVisibleError(INVALID);
  const r = value as Record<string, unknown>;
  for (const v of Object.values(r))
    if (typeof v === 'string' && v.length > 16_384) throw new UserVisibleError(INVALID);
  try {
    const session = validateSession(value);
    accountId(session.userId);
    if (
      !Number.isSafeInteger(session.expireTime) ||
      session.expireTime < 0 ||
      !Number.isSafeInteger(session.saveTime) ||
      session.saveTime < 0
    )
      throw new UserVisibleError(INVALID);
    return session;
  } catch {
    throw new UserVisibleError(INVALID);
  }
}

export async function readStartupSession(
  store: Pick<Store, 'bytes'>,
  cipher: AccountCipher,
): Promise<AuthSession | undefined> {
  const bytes = await store.bytes('session.bin');
  if (!bytes?.length || !cipher.available()) return undefined;
  try {
    return sessionValue(JSON.parse(cipher.decrypt(bytes)));
  } catch {
    return undefined;
  }
}

/* 会话仅限主进程访问。 */
export class AccountVault {
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private store: Pick<Store, 'directory' | 'atomic'>,
    private cipher: AccountCipher,
    private now: () => number = Date.now,
  ) {}

  private sequence<T>(action: () => Promise<T>): Promise<T> {
    const result = this.tail.then(action);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async load(): Promise<SavedSession[]> {
    let bytes: Buffer;
    try {
      // 会话读取区分缺失和读取失败。

      bytes = await readFile(path.join(this.store.directory, FILE));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new UserVisibleError('无法读取已保存的账号会话，原文件已保留，请检查文件权限。');
    }
    if (!this.cipher.available()) throw new UserVisibleError(UNAVAILABLE);
    if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new UserVisibleError(INVALID);
    try {
      const plaintext = this.cipher.decrypt(bytes);
      if (typeof plaintext !== 'string' || Buffer.byteLength(plaintext) > MAX_PLAINTEXT_BYTES)
        throw new UserVisibleError(INVALID);
      const raw = JSON.parse(plaintext) as Record<string, unknown>;
      if (
        !raw ||
        raw.version !== 1 ||
        !Array.isArray(raw.accounts) ||
        raw.accounts.length > MAX_ACCOUNTS
      )
        throw new UserVisibleError(INVALID);
      const seen = new Set<string>();
      return raw.accounts.map((value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new UserVisibleError(INVALID);
        const r = value as Record<string, unknown>;
        const id = accountId(r.id);
        const session = sessionValue(r.session);
        if (
          seen.has(id) ||
          id !== session.userId ||
          typeof r.name !== 'string' ||
          !r.name.trim() ||
          r.name.length > 200 ||
          /[\x00-\x1f\x7f]/.test(r.name) ||
          typeof r.lastUsed !== 'number' ||
          !Number.isSafeInteger(r.lastUsed) ||
          r.lastUsed < 0
        )
          throw new UserVisibleError(INVALID);
        seen.add(id);
        return { id, name: r.name, lastUsed: r.lastUsed, session };
      });
    } catch {
      throw new UserVisibleError(INVALID);
    }
  }

  private async persist(accounts: SavedSession[]): Promise<void> {
    if (!this.cipher.available()) throw new UserVisibleError(UNAVAILABLE);
    const plaintext = JSON.stringify({ version: 1, accounts });
    if (Buffer.byteLength(plaintext) > MAX_PLAINTEXT_BYTES)
      throw new UserVisibleError('保存的账号信息过大');
    let encrypted: Buffer;
    try {
      encrypted = this.cipher.encrypt(plaintext);
    } catch {
      throw new UserVisibleError('系统凭据加密失败，原账号会话已保留，请稍后重试。');
    }
    if (!Buffer.isBuffer(encrypted) || !encrypted.length || encrypted.length > MAX_FILE_BYTES)
      throw new UserVisibleError('系统凭据加密失败，原账号会话已保留，请稍后重试。');
    try {
      await this.store.atomic(FILE, encrypted);
    } catch {
      throw new UserVisibleError('账号会话保存失败，原账号会话已保留，请稍后重试。');
    }
  }

  list(): Promise<SavedAccount[]> {
    return this.sequence(async () =>
      (await this.load())
        .map(({ id, name, lastUsed }) => ({ id, name, lastUsed }))
        .sort((a, b) => b.lastUsed - a.lastUsed || a.id.localeCompare(b.id)),
    );
  }

  remember(value: AuthSession, name?: string, activated = true): Promise<void> {
    return this.sequence(async () => {
      if (!this.cipher.available()) throw new UserVisibleError(UNAVAILABLE);
      const session = sessionValue(value);
      if (session.expireTime <= this.now())
        throw new UserVisibleError('账号会话已过期，请重新扫码登录。');
      const accounts = await this.load();
      const old = accounts.find((entry) => entry.id === session.userId);
      if (!old && accounts.length >= MAX_ACCOUNTS)
        throw new UserVisibleError('最多保存 8 个账号，请先移除一个已保存的账号。');
      const cleanName = name
        ?.replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 200);
      const entry: SavedSession = {
        id: session.userId,
        name: cleanName || old?.name || `小米账号 ${session.userId}`.slice(0, 200),
        lastUsed: activated ? this.now() : (old?.lastUsed ?? 0),
        session,
      };
      await this.persist(
        old ? accounts.map((item) => (item.id === entry.id ? entry : item)) : [...accounts, entry],
      );
    });
  }

  read(id: string): Promise<AuthSession | undefined> {
    return this.sequence(async () => {
      accountId(id);
      const accounts = await this.load();
      const entry = accounts.find((item) => item.id === id);
      if (!entry) return undefined;
      if (entry.session.expireTime <= this.now() && !entry.session.passToken)
        throw new UserVisibleError('此账号的登录已过期，请重新扫码登录。');
      return structuredClone(entry.session);
    });
  }

  markUsed(id: string): Promise<void> {
    return this.sequence(async () => {
      accountId(id);
      const accounts = await this.load();
      const entry = accounts.find((item) => item.id === id);
      if (entry) {
        entry.lastUsed = this.now();
        await this.persist(accounts);
      }
    });
  }

  forget(id: string): Promise<void> {
    return this.sequence(async () => {
      accountId(id);
      const accounts = await this.load();
      if (accounts.some((entry) => entry.id === id))
        await this.persist(accounts.filter((entry) => entry.id !== id));
    });
  }
}
