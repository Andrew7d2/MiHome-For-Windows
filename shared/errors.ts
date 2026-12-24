export function errorMessage(error: unknown, fallback = '操作失败，请重试。'): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return (
    message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim() || fallback
  );
}

export class UserVisibleError extends Error {}

export function safeUserMessage(message: string, fallback: string): string {
  return message.length <= 300 &&
    message.length > 0 &&
    !/[\r\n\x00-\x1f]|\b(?:https?|xiaomi):|[a-z]:[\\/]|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:cookie|token|password|pass_o|s?security|authorization|secret|credential|session|api[_ -]?key|private[_ -]?key|device[_ -]?key)\s*[:=]/i.test(
      message,
    )
    ? message
    : fallback;
}

export function publicErrorMessage(error: unknown, fallback = '操作失败，请刷新后重试。'): string {
  return error instanceof UserVisibleError ? safeUserMessage(error.message, fallback) : fallback;
}
