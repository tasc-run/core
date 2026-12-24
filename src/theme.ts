import tokens from './themes.json' with { type: 'json' };

export type Mode = 'light' | 'dark';
export type Theme = { mode: Mode } & typeof tokens[Mode];

export function resolveTheme(preference = tokens.defaultPreference, system?: string): Theme {
  let mode = preference;
  if (preference === 'system') {
    mode = system === 'dark' || system === 'light' ? system : tokens.fallback;
  }
  if (mode !== 'light' && mode !== 'dark') throw new Error('Expected system, light or dark');
  return { mode, ...tokens[mode] };
}
