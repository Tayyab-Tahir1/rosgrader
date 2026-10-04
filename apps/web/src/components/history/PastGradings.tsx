import type { PastGrading } from "@/lib/history/responses/visible";

/** A grading as the page may show it: `commentTeachers` is present only in an admin's copy. */
export type ShownPastGrading = PastGrading & { commentTeachers?: string | null; when: string };

const points = (g: number | null) => (g === null ? "no grade" : `${Number.isInteger(g) ? g : g.toFixed(2)} points`);

/**
 * Imported past gradings (S26), read-only: grade, answers, the comment to the student and who graded; the comment to
 * the teachers only when the caller passed it (admins). Every sheet cell is rendered as React text, never as markup.
 */
export function PastGradings({ items, showStudent = false, heading = "Past gradings" }: { items: ShownPastGrading[]; showStudent?: boolean; heading?: string }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="past-gradings-title" className="border-t border-rule px-4 py-3" data-testid="past-gradings">
      <h2 id="past-gradings-title" className="mb-2 text-[0.8125rem] font-semibold">
        {heading} <span className="font-mono text-xs text-ink-3">{items.length}</span>
      </h2>
      <ul className="grid gap-2">
        {items.map((g) => {
          const answers = Object.entries(g.answers);
          return (
            <li key={g.id} className="grid gap-1 rounded-[var(--panel-radius)] border border-rule bg-sunken px-3 py-2 text-[0.8125rem]">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <strong className="font-medium">{points(g.grade)}</strong>
                <span className="text-ink-2">
                  {showStudent ? `${g.studentName} · ` : ""}
                  {g.taskTitle} · by {g.graderName} · {g.when}
                </span>
                <span className="text-xs text-ink-3">
                  {g.label}
                  {g.latest ? "" : " · earlier grading"}
                </span>
              </p>
              {g.commentStudent && (
                <p className="whitespace-pre-wrap text-ink-2">
                  <span className="text-xs text-ink-3">To the student: </span>
                  {g.commentStudent}
                </p>
              )}
              {g.commentTeachers && (
                <p className="whitespace-pre-wrap text-ink-2" data-testid="past-grading-teachers">
                  <span className="text-xs text-ink-3">To the teachers (admins only): </span>
                  {g.commentTeachers}
                </p>
              )}
              {answers.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-xs text-ink-3">Answers ({answers.length})</summary>
                  <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 text-xs">
                    {answers.map(([q, a]) => (
                      <div key={q} className="contents">
                        <dt className="text-ink-2">{q}</dt>
                        <dd className="text-right">{a}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
