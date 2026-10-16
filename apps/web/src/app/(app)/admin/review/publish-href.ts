/** Review → Publish for one task (S46): where approved grades are sent to Moodle. */
export function publishHref(taskId?: number, opts: { adjust?: boolean } = {}): string {
  const q = new URLSearchParams({ tab: "publish", ...(taskId ? { task: String(taskId) } : {}), ...(opts.adjust ? { adjust: "1" } : {}) });
  return `/admin/review?${q}`;
}
