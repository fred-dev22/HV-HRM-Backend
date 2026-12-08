// Listes gardees en JSON dans une colonne : grille d'evaluation, diplomes,
// formations.
export interface Criterion {
  label: string;
  weight: number;
}

function parseArray<T>(json: string | null | undefined): T[] {
  try {
    const value: unknown = JSON.parse(json || '[]');
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

export const parseCriteria = (json?: string | null) => parseArray<Criterion>(json);
export const parseTexts = (json?: string | null) => parseArray<string>(json);

export function criteriaJson(criteria: Criterion[]) {
  return JSON.stringify(criteria.map((c) => ({ label: c.label.trim(), weight: c.weight })).filter((c) => c.label));
}

// Sans vides ni doublons (casse ignoree), dans l'ordre de saisie.
export function cleanTexts(values: string[]) {
  const seen = new Set<string>();
  return values
    .map((v) => v.trim())
    .filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()));
}
