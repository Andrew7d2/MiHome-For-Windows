export function errorMessage(error: unknown, fallback = '操作失败，请重试。'): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return (
    message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim() || fallback
  );
}
