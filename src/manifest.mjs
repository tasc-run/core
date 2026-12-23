const isId = value => typeof value === 'string' && value.length <= 32 &&
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);

export function accepts(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  const { format, id, applications } = manifest;
  return Object.keys(manifest).length === 3 &&
    format === 'tasc.cartridge.v0' && isId(id) &&
    Array.isArray(applications) && applications.length >= 1 && applications.length <= 16 &&
    applications.every(isId) && new Set(applications).size === applications.length;
}
