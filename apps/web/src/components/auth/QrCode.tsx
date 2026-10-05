/** Modules of light margin around the code: scanners need a quiet zone of about four modules. */
const QUIET_ZONE = 4;

/** One SVG path for every dark module (`M x y h1 v1 h-1 z`), so the code is a single element, never innerHTML. */
export function qrPath(matrix: readonly (readonly boolean[])[]): string {
  const parts: string[] = [];
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) parts.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`);
    }),
  );
  return parts.join("");
}

/**
 * A QR code from a module matrix (`true` = dark), drawn dark on white in both themes: phone cameras read light-on-dark
 * codes badly. `label` is what a screen reader hears instead.
 */
export function QrCode({ matrix, label, className }: { matrix: readonly (readonly boolean[])[]; label: string; className?: string }) {
  const size = matrix.length + QUIET_ZONE * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className={className} data-testid="qr-code">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={qrPath(matrix)} fill="#000000" />
    </svg>
  );
}
