interface Named {
  name: string;
  config: { label?: string };
}

/** What a tunnel is called on screen: its display name, or its name without one. */
export function displayName(t: Named): string {
  return t.config.label?.trim() || t.name;
}

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Display order: by display name ignoring case, then by name. */
export function byDisplayName(a: Named, b: Named): number {
  return byText(displayName(a), displayName(b)) || byText(a.name, b.name);
}
