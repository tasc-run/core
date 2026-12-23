import tokens from './themes.json' with { type: 'json' };

export function resolveTheme(preference = tokens.defaultPreference, system) {
  let mode = preference;
  if (preference === 'system') {
    mode = system === 'dark' || system === 'light' ? system : tokens.fallback;
  }
  if (mode !== 'light' && mode !== 'dark') throw new Error('Expected system, light or dark');
  return { mode, ...tokens[mode] };
}
