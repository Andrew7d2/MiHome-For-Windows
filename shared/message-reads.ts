import type { HomeMessage, Notice } from './types';

export const messageReadKey = (message: Notice, cloud: boolean) =>
  JSON.stringify([cloud ? 'cloud' : 'app', message.id, message.at]);

export function parseMessageReads(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(value)
      ? [
          ...new Set(
            value.filter((id): id is string => typeof id === 'string' && id.length <= 1000),
          ),
        ].slice(-2000)
      : [];
  } catch {
    return [];
  }
}

export function applyMessageReads(notices: Notice[], messages: HomeMessage[], ids: string[]) {
  const seen = new Set(ids);
  const local = notices.map((notice) => ({
    ...notice,
    read: seen.has(messageReadKey(notice, false)),
  }));
  const cloud = messages.map((message) => ({
    ...message,
    read: seen.has(messageReadKey(message, true)) ? true : message.read,
  }));
  return {
    notices: local,
    messages: cloud,
    unreadCount: cloud.filter((m) => m.read === false).length,
    totalUnreadCount:
      local.filter((m) => !m.read).length + cloud.filter((m) => m.read === false).length,
  };
}
