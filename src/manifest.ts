interface Manifest {
  format: 'tasc.cartridge.v0';
  id: string;
  applications: string[];
}

const isId = (value: unknown): value is string => typeof value === 'string' && value.length <= 32 &&
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);

export function accepts(manifest: unknown): manifest is Manifest {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  if (!('format' in manifest && 'id' in manifest && 'applications' in manifest)) return false;
  const { format, id, applications } = manifest;
  return Object.keys(manifest).length === 3 &&
    format === 'tasc.cartridge.v0' && isId(id) &&
    Array.isArray(applications) && applications.length >= 1 && applications.length <= 16 &&
    applications.every(isId) && new Set(applications).size === applications.length;
}
