function parseAccept(header: string) {
  return header.split(',').flatMap((raw, position) => {
    const [first = '', ...params] = raw.split(';').map((s) => s.trim());
    const type = first.toLowerCase();
    if (!type) return [];
    let q = 1;
    for (const param of params) {
      const [name, value] = param.split('=').map((s) => s.trim());
      if (name === 'q' && !Number.isNaN(Number(value))) q = Math.max(0, Math.min(1, Number(value)));
    }
    const specificity = type === '*/*' ? 0 : type.endsWith('/*') ? 1 : 2;
    return [{ type, q, specificity, position }];
  });
}

export function preferredType(header: string | undefined, produces: string[]): string | null {
  const entries = parseAccept(header ?? '').sort((a, b) => b.specificity - a.specificity);
  if (entries.length === 0) return produces[0] ?? null;

  const acceptable = produces.flatMap((type) => {
    const wildcard = `${type.split('/')[0]}/*`;
    const match = entries.find((entry) => [type, wildcard, '*/*'].includes(entry.type));
    return match && match.q > 0 ? [{ ...match, type }] : [];
  });
  acceptable.sort((a, b) => b.q - a.q || a.position - b.position);
  return acceptable[0]?.type ?? null;
}
