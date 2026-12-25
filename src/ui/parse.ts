// SPDX-License-Identifier: MPL-2.0
// Static Tasc UI syntax. Only literal strings, integers, booleans and named
// bindings are accepted. There is no JSX runtime or evaluation of app code.
export type Element = { tag: string; props: Map<string, string>; children: Element[] };

export function parseViews(source: string) {
  let rest = source.replace(/^\s*\/\/[^\n]*$/gm, '').trimStart();
  function take(re: RegExp) {
    const match = re.exec(rest);
    if (!match) throw Error('Invalid screen syntax near ' + rest.slice(0, 60));
    rest = rest.slice(match[0].length).trimStart();
    return match;
  }
  function parse(): Element {
    const [, tag] = take(/^<([A-Z]\w*)\b/);
    const props = new Map<string, string>();
    const children: Element[] = [];
    while (!rest.startsWith('>') && !rest.startsWith('/>')) {
      const [, name, value] = take(/^([a-z]\w*)=("[^"\n\\]*"|\{(?:!?[a-z]\w*|\d+)\})/);
      if (props.has(name)) throw Error(tag + ' repeats ' + name);
      props.set(name, value);
    }
    if (take(/^(\/?>)/)[1] === '>') {
      while (!rest.startsWith('</')) children.push(parse());
      if (take(/^<\/(\w+)>/)[1] !== tag) throw Error('Unclosed ' + tag);
    }
    return { tag, props, children };
  }

  const views: { name: string; args: string; root: Element }[] = [];
  const names = new Set<string>();
  while (rest) {
    const [, name, args] = take(/^export const ([A-Z]\w*)\s*=\s*\(([^)]*)\)\s*=>\s*\(/);
    if (names.has(name)) throw Error('Duplicate screen ' + name);
    names.add(name);
    const root = parse();
    if (root.tag !== 'Screen' || root.props.size || !root.children.length) throw Error('Expected nonempty Screen in ' + name);
    take(/^\);/);
    views.push({ name, args, root });
  }
  if (!views.length) throw Error('No screens');
  return views;
}
