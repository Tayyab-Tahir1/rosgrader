/**
 * S41: which reference files belong to a task, from its number — "Task 4.1" takes the files in a `task4` folder and
 * files named for it (`task4_1.launch.py`), but not those named for another part (`task4_2.launch.py`). Pure; an admin
 * can replace the match per task.
 */
export function taskNumber(title: string): { major: number; minor: number | null } | null {
  // the part number must be attached ("4.1", "4_1"): in "Task 2 - 3D robot" the 3 belongs to the name
  const m = /task\s*[-_ ]?\s*(\d+)(?:[._](\d{1,2})(?!\d))?/i.exec(title);
  return m ? { major: Number(m[1]), minor: m[2] === undefined ? null : Number(m[2]) } : null;
}

export function matchReferenceFiles(paths: readonly string[], taskTitle: string): string[] {
  const n = taskNumber(taskTitle);
  if (!n) return [];
  const named = new RegExp(`task[_-]?${n.major}(?:[._-](\\d+))?(?!\\d)`, "i");
  const out: string[] = [];
  for (const path of paths) {
    const segments = path.split("/");
    const name = segments[segments.length - 1];
    const inFolder = segments.slice(0, -1).some((s) => s.toLowerCase() === `task${n.major}`);
    const m = named.exec(name);
    // a file named for another part of the task ("task4_2" for Task 4.1) belongs to that part
    if (m && m[1] !== undefined && n.minor !== null && Number(m[1]) !== n.minor) continue;
    if (inFolder || m) out.push(path);
  }
  return out.sort();
}
