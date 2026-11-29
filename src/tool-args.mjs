// Tolerate JSON numeric strings only where the published tool schema expects a number.
// Also flatten common nested coordinate wrappers ({position/target/pos/coords/location})
// onto top-level x/y/z when the tool schema expects top-level x and z (e.g. travel_to).
export function normalizeToolArgs(value, schema = {}) {
  if (['number', 'integer'].includes(schema.type) && typeof value === 'string') {
    const text = value.trim();
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text))) return Number(text);
  }
  if (schema.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    let source = value;
    if (schema.properties?.x && schema.properties?.z && value.x === undefined && value.z === undefined) {
      for (const alias of ['position', 'target', 'pos', 'coords', 'location']) {
        const nested = value[alias];
        if (nested && typeof nested === 'object' && !Array.isArray(nested) && nested.x !== undefined && nested.z !== undefined) {
          source = { ...value, x: nested.x, ...(nested.y !== undefined && schema.properties?.y ? { y: nested.y } : {}), z: nested.z };
          delete source[alias];
          break;
        }
        if (Array.isArray(nested) && (nested.length === 2 || nested.length === 3)) {
          const [nx, nyOrNz, nz] = nested;
          source = nested.length === 3
            ? { ...value, x: nx, ...(schema.properties?.y ? { y: nyOrNz } : {}), z: nz }
            : { ...value, x: nx, z: nyOrNz };
          delete source[alias];
          break;
        }
      }
    }
    return Object.fromEntries(Object.entries(source).map(([key, item]) => [key, normalizeToolArgs(item, schema.properties?.[key])]));
  }
  if (schema.type === 'array' && Array.isArray(value)) return value.map(item => normalizeToolArgs(item, schema.items));
  return value;
}
