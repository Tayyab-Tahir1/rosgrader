/** A grade as the history views print it: up to two decimals, "—" for none. */
export const fmtGrade = (g: number | null) => (g === null ? "—" : String(Math.round(g * 100) / 100));
