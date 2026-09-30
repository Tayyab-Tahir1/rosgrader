import { isAnswerable, mediaOf, type Rubric, unitsOf } from "./model";

export interface LintIssue {
  level: "error" | "warning";
  code:
    | "duplicate_key"
    | "empty_options"
    | "empty_label"
    | "duplicate_option"
    | "empty_title"
    | "no_required"
    | "empty_section"
    | "missing_media"
    | "missing_alt"
    | "no_items";
  message: string;
  sectionId?: string;
  itemId?: string;
}

/**
 * Builder validation. Errors block publishing (duplicate keys, empty option lists/labels, untitled
 * questions); warnings are shown but allowed (no required items, missing alt text or images, empty sections).
 */
export function lintRubric(rubric: Pick<Rubric, "sections">): LintIssue[] {
  const issues: LintIssue[] = [];
  const units = unitsOf(rubric);
  if (units.length === 0) {
    issues.push({ level: "error", code: "no_items", message: "The sheet has no questions to answer." });
  }

  const seen = new Map<string, number>();
  for (const u of units) seen.set(u.keyNorm, (seen.get(u.keyNorm) ?? 0) + 1);
  for (const [key, n] of seen) {
    if (n > 1) {
      const unit = units.find((u) => u.keyNorm === key);
      issues.push({
        level: "error",
        code: "duplicate_key",
        message: `${n} questions share the answer key “${key}” — rename one so answers stay distinct.`,
        sectionId: unit?.sectionId,
        itemId: unit?.itemId,
      });
    }
  }

  for (const section of rubric.sections) {
    if (section.items.length === 0) {
      issues.push({ level: "warning", code: "empty_section", message: `Section “${section.title || "Untitled"}” is empty.`, sectionId: section.id });
    }
    for (const item of section.items) {
      const at = { sectionId: section.id, itemId: item.id };
      if (isAnswerable(item) && item.title.trim() === "") {
        issues.push({ level: "error", code: "empty_title", message: "A question has no title.", ...at });
      }
      const name = item.title.trim() || "Untitled question";
      let labels: string[] = [];
      if (item.type === "grid") {
        if (item.columns.length === 0 || item.rows.length === 0) {
          issues.push({ level: "error", code: "empty_options", message: `“${name}” needs at least one row and one column.`, ...at });
        }
        labels = item.columns.map((c) => c.label);
        if (item.rows.some((r) => r.label.trim() === "")) {
          issues.push({ level: "error", code: "empty_label", message: `“${name}” has a row without a label.`, ...at });
        }
      } else if (item.type === "single_choice" || item.type === "multi_choice" || item.type === "dropdown") {
        if (item.options.length === 0) {
          issues.push({ level: "error", code: "empty_options", message: `“${name}” has no options.`, ...at });
        }
        labels = item.options.map((o) => o.label);
      }
      if (labels.some((l) => l.trim() === "")) {
        issues.push({ level: "error", code: "empty_label", message: `“${name}” has an option without a label.`, ...at });
      }
      if (new Set(labels).size !== labels.length) {
        issues.push({ level: "error", code: "duplicate_option", message: `“${name}” has two options with the same label.`, ...at });
      }
      const optionMedia = item.type === "single_choice" || item.type === "multi_choice" || item.type === "dropdown" ? item.options.flatMap((o) => o.media ?? []) : [];
      for (const m of [...(item.media ?? []), ...optionMedia]) {
        if (!m.mediaId) issues.push({ level: "warning", code: "missing_media", message: `An image in “${name}” is missing (import it again or upload it).`, ...at });
      }
    }
  }

  for (const m of mediaOf(rubric)) {
    if (m.alt.trim() === "") {
      issues.push({ level: "warning", code: "missing_alt", message: `A ${m.kind} has no alt text — graders using a screen reader won't know what it shows.` });
    }
  }
  for (const s of rubric.sections) {
    for (const m of s.media ?? []) {
      if (!m.mediaId) issues.push({ level: "warning", code: "missing_media", message: `An image in section “${s.title}” is missing.`, sectionId: s.id });
    }
  }

  if (units.length > 0 && !units.some((u) => u.required)) {
    issues.push({ level: "warning", code: "no_required", message: "No question is required — Submit will be possible with an empty sheet." });
  }
  return issues;
}

export function hasErrors(issues: LintIssue[]): boolean {
  return issues.some((i) => i.level === "error");
}
