/**
 * Stand-ins for the student's PNG screenshots (the mockup ships no binary assets).
 * Colours imitate the captured apps, not ROSGrader's theme, so they are fixed on purpose.
 */
export function RqtGraphShot() {
  const node = (x: number, y: number, label: string) => (
    <g>
      <ellipse cx={x} cy={y} rx="78" ry="22" fill="#fff" stroke="#1f1f1f" strokeWidth="1.5" />
      <text x={x} y={y + 5} textAnchor="middle" fontSize="14" fontFamily="DejaVu Sans, sans-serif" fill="#1f1f1f">{label}</text>
    </g>
  );
  const topic = (x: number, y: number, label: string) => (
    <g>
      <rect x={x - 70} y={y - 18} width="140" height="36" fill="#fff" stroke="#1f1f1f" strokeWidth="1.5" />
      <text x={x} y={y + 5} textAnchor="middle" fontSize="13" fontFamily="DejaVu Sans, sans-serif" fill="#1f1f1f">{label}</text>
    </g>
  );
  return (
    <svg viewBox="0 0 640 300" role="img" aria-label="rqt_graph: /walker publishes /velocity and /name_and_time, both consumed by /position_calculator" className="h-auto w-full">
      <rect width="640" height="300" fill="#efefef" />
      <rect width="640" height="26" fill="#d9d9d9" />
      <text x="12" y="18" fontSize="12" fontFamily="DejaVu Sans, sans-serif" fill="#333">rqt_graph__RosGraph - rqt</text>
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 10 5 0 10z" fill="#1f1f1f" />
        </marker>
      </defs>
      {node(110, 160, "/walker")}
      {topic(320, 105, "/velocity")}
      {topic(320, 215, "/name_and_time")}
      {node(530, 160, "/position_calculator")}
      <g stroke="#1f1f1f" strokeWidth="1.4" fill="none" markerEnd="url(#arrow)">
        <path d="M170 146 C210 120 230 108 248 106" />
        <path d="M170 174 C210 200 230 212 248 214" />
        <path d="M392 106 C420 110 440 125 468 146" />
        <path d="M392 214 C420 210 440 195 468 174" />
      </g>
    </svg>
  );
}

export function TerminalShot({ code }: { code: string }) {
  const lines = [
    `[walker]: velocity: x=1.0 y=-1.0`,
    `[walker]: name_and_time: ${code},1758190921.43`,
    `[position_calculator]: Student ${code} contacted me, and told me that current time is: 1758190921.43`,
    `[position_calculator]: position: (1.00, -1.00)`,
    `[walker]: velocity: x=0.0 y=1.0`,
    `[walker]: name_and_time: ${code},1758190922.43`,
    `[position_calculator]: position: (1.00, 0.00)`,
  ];
  return (
    <svg viewBox="0 0 640 300" role="img" aria-label="Terminal output of both nodes" className="h-auto w-full">
      <rect width="640" height="300" fill="#300a24" />
      <rect width="640" height="26" fill="#2c2c2c" />
      <text x="12" y="18" fontSize="12" fontFamily="DejaVu Sans Mono, monospace" fill="#ddd">student@ros2: ~/ros2_ws</text>
      {lines.map((l, i) => (
        <text key={i} x="12" y={52 + i * 22} fontSize="12" fontFamily="DejaVu Sans Mono, monospace" fill="#e8e8e8">
          <tspan fill="#8ae234">[INFO]</tspan> {l}
        </text>
      ))}
    </svg>
  );
}
