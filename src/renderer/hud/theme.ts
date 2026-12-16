/** Named accent colors shared by panels, marks and the HUD theme switch. Quiet shades; default: blue. */
export const ACCENTS = {
  blue: '#7c9fd9',
  gold: '#c9a15f',
  red: '#cf6a6a',
  orange: '#c98a5f',
  crimson: '#a65252',
  cyan: '#6fa9b5',
  green: '#7fb08a',
  violet: '#9d8fc4',
  white: '#d5d7db',
} as const;

export type AccentName = keyof typeof ACCENTS;
export const ACCENT_NAMES = Object.keys(ACCENTS) as AccentName[];

export const accentColor = (name?: string) => (name ? ACCENTS[name as AccentName] ?? name : undefined);
