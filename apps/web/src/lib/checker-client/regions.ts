/**
 * Matched regions of the checker's similarity report (`SimilarityMatch.regions`, checker ≥ 0.2.0) and what the review
 * workspace derives from them: copied *sections* of one file (overlapping ranges of several peers merged), per-file
 * peer counts for the tree, and next/previous stepping. Pure; no I/O.
 */
export type LineRange = [start: number, end: number];

export interface MatchedRegion {
  /** This student's file as the checker saw it (path relative to its unpack root). */
  file: string;
  lines: LineRange;
  peerFile: string;
  peerLines: LineRange;
  tokens: number;
}

export interface SectionPeer {
  studentId: number;
  peerFile: string;
  peerLines: LineRange;
}

export interface CopySection {
  start: number;
  end: number;
  peers: SectionPeer[];
}

export interface PeerRegions {
  studentId: number;
  regions: MatchedRegion[];
}

/** Checker paths are relative to its unpack root, tree paths to the archive: equal, or one is a `/`-suffix of the other. */
export function sameFile(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/**
 * Copied sections of `file`: every peer's ranges, overlapping or touching ranges merged into one section that lists
 * each peer once per range it matched (with the peer's own file and lines). Sorted by start line.
 */
export function sectionsForFile(peers: PeerRegions[], file: string): CopySection[] {
  const items = peers
    .flatMap((p) => p.regions.filter((r) => sameFile(r.file, file)).map((r) => ({ studentId: p.studentId, region: r })))
    .sort((x, y) => x.region.lines[0] - y.region.lines[0] || x.region.lines[1] - y.region.lines[1] || x.studentId - y.studentId);
  const sections: CopySection[] = [];
  for (const { studentId, region } of items) {
    const peer: SectionPeer = { studentId, peerFile: region.peerFile, peerLines: region.peerLines };
    const last = sections.at(-1);
    if (last && region.lines[0] <= last.end + 1) {
      last.end = Math.max(last.end, region.lines[1]);
      last.peers.push(peer);
    } else {
      sections.push({ start: region.lines[0], end: region.lines[1], peers: [peer] });
    }
  }
  return sections;
}

export interface PeerMatch extends PeerRegions {
  /** Plain names of this student's files that match (older reports carry no regions, only these). */
  sharedFiles: string[];
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** Peers whose match touches the tree path `path`: a region in it, or its plain name among the shared files. */
export function peersForFile(peers: PeerMatch[], path: string): number[] {
  return peers.filter((p) => p.regions.some((r) => sameFile(r.file, path)) || p.sharedFiles.includes(baseName(path))).map((p) => p.studentId);
}

/** Distinct peers per tree path (paths without any peer are left out). */
export function copyCountsByPath(peers: PeerMatch[], paths: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const n = peersForFile(peers, path).length;
    if (n > 0) counts.set(path, n);
  }
  return counts;
}

/** The file (checker path, else a shared plain name) holding the most matched tokens — where "Compare all" starts. */
export function bestFile(peers: PeerMatch[]): string | null {
  const tokens = new Map<string, number>();
  for (const r of peers.flatMap((p) => p.regions)) tokens.set(r.file, (tokens.get(r.file) ?? 0) + r.tokens);
  const top = [...tokens.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return top?.[0] ?? peers.flatMap((p) => p.sharedFiles)[0] ?? null;
}

/** The first copied spot in tree order: the first of `paths` with a match, at its first matched line (null without regions). */
export function firstMatch(peers: PeerMatch[], paths: string[]): { file: string; line: number | null } | null {
  for (const path of paths) {
    if (peersForFile(peers, path).length === 0) continue;
    const line = sectionsForFile(peers, path)[0]?.start ?? null;
    return { file: path, line };
  }
  return null;
}

/** The section after (`dir` 1) or before (`dir` −1) `line`, wrapping around; `null` line starts from the edge. */
export function adjacentSection(sections: CopySection[], line: number | null, dir: 1 | -1): CopySection | null {
  if (sections.length === 0) return null;
  if (dir === 1) return sections.find((s) => line === null || s.start > line) ?? sections[0];
  const before = sections.filter((s) => line === null || s.start < line);
  return before.at(-1) ?? sections.at(-1)!;
}

/** Pairs of equivalent lines `[this student's line, the peer's line]`, strictly increasing on both sides. */
export type Anchors = [mine: number, theirs: number][];

/** Scroll anchors of one pair: the first and last line of every matched range (ranges that cross are dropped). */
export function anchorsOf(regions: MatchedRegion[]): Anchors {
  const anchors: Anchors = [];
  const push = (mine: number, theirs: number) => {
    const last = anchors.at(-1);
    if (!last || (mine > last[0] && theirs > last[1])) anchors.push([mine, theirs]);
  };
  for (const r of [...regions].sort((x, y) => x.lines[0] - y.lines[0] || x.lines[1] - y.lines[1])) {
    push(r.lines[0], r.peerLines[0]);
    push(r.lines[1], r.peerLines[1]);
  }
  return anchors;
}

export function invertAnchors(anchors: Anchors): Anchors {
  return anchors.map(([mine, theirs]) => [theirs, mine]);
}

/** The line equivalent to `line` on the other side: interpolated between anchors, same offset beyond the ends. */
export function mapLine(anchors: Anchors, line: number): number {
  if (anchors.length === 0) return line;
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (line <= first[0]) return first[1] + (line - first[0]);
  if (line >= last[0]) return last[1] + (line - last[0]);
  const i = anchors.findIndex((a) => a[0] > line);
  const [x0, y0] = anchors[i - 1];
  const [x1, y1] = anchors[i];
  return y0 + ((line - x0) * (y1 - y0)) / (x1 - x0);
}
