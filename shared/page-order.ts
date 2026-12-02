export const DEFAULT_PAGE_ORDER = [
  'home',
  'rooms',
  'devices',
  'vacuum',
  'scenes',
  'security',
  'environment',
  'energy',
  'consumables',
  'settings',
] as const;

type NavigationPage = (typeof DEFAULT_PAGE_ORDER)[number];
const allowed = new Set<string>(DEFAULT_PAGE_ORDER);

export function normalizePageOrder(value: unknown): NavigationPage[] {
  const ordered = new Set<NavigationPage>();
  for (const id of Array.isArray(value) ? value : [])
    if (typeof id === 'string' && id !== 'settings' && allowed.has(id))
      ordered.add(id as NavigationPage);
  for (const id of DEFAULT_PAGE_ORDER) if (id !== 'settings') ordered.add(id);
  return [...ordered, 'settings'];
}
