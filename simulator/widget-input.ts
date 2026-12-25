// SPDX-License-Identifier: MPL-2.0
// Shared keyboard and touch-editor bindings for both device monitors.
export function editField(id: string | undefined, caption: string) {
  if (id === 'contacts') return /^(Name|Phone|Find)\b/.exec(caption)?.[1];
  if (id === 'pack' && caption.startsWith('Item / ')) return 'Item';
  if (id === 'mesh' && caption.startsWith('Msg / ')) return 'Message';
}
export function textApp(id: string | undefined) {
  return id === 'contacts' || id === 'pack' || id === 'mesh';
}
export function confirming(caption: string) {
  return /^(TEST SOS\?|Send SOS\?|Delete\?|Uncheck all\?)|\/ Send\?/.test(caption);
}
export function numericApp(id: string | undefined) {
  return id === 'calculator' || id === 'units';
}
export function copyAvailable(id: string | undefined, caption: string) {
  return numericApp(id) || (id === 'mesh' && caption.includes(' / RX ')) || (id === 'contacts' && /^[#*]\d\d /.test(caption)) ||
    (id === 'pack' && /^\d\d \[[ x]\]/.test(caption));
}
export function numericKey(id: string | undefined, key: string) {
  if (id === 'units' && key === '-') return '~';
  return key === 'Backspace' ? 'B' : key === 'Delete' ? 'C' : key === ',' ? '.' : key.toUpperCase();
}
