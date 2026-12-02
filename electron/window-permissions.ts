export function allowIpcSource(
  requestingUrl: string,
  appUrl: string,
  owned: boolean,
  mainFrame: boolean,
): boolean {
  if (!owned || !mainFrame) return false;
  try {
    const request = new URL(requestingUrl),
      app = new URL(appUrl);
    return (
      request.protocol === 'file:' &&
      request.host === app.host &&
      request.pathname === app.pathname &&
      !request.username &&
      !request.password &&
      !request.hash &&
      (request.search === '' || request.search === '?tray=1')
    );
  } catch {
    return false;
  }
}

export function allowWindowPermission(
  permission: string,
  requestingUrl: string,
  appUrl: string,
  owned: boolean,
  mainFrame: boolean,
): boolean {
  if (permission !== 'fullscreen' || !owned || !mainFrame) return false;
  try {
    const request = new URL(requestingUrl),
      app = new URL(appUrl);
    return (
      request.protocol === 'file:' && request.host === app.host && request.pathname === app.pathname
    );
  } catch {
    return false;
  }
}
