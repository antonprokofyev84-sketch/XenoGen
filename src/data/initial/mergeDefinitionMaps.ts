export function mergeDefinitionMaps<T>(
  registryName: string,
  ...sources: Readonly<Record<string, T>>[]
): Record<string, T> {
  const definitions = new Map<string, T>();

  for (const source of sources) {
    for (const [id, definition] of Object.entries(source)) {
      if (definitions.has(id)) {
        throw new Error(`${registryName}: повторяющийся ID "${id}"`);
      }
      definitions.set(id, definition);
    }
  }

  return Object.fromEntries(definitions);
}
