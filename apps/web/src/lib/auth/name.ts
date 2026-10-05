import { DomainError } from "./types";

const NAME_MIN = 2;
const NAME_MAX = 100;

/** S33: the name a person types for themselves: trimmed, inner whitespace collapsed, 2–100 characters. */
export function normalizeFullName(fullName: string): string {
  const name = fullName.trim().replace(/\s+/g, " ");
  const length = [...name].length;
  if (length < NAME_MIN || length > NAME_MAX) throw new DomainError("invalid_name", "Enter your name (2–100 characters).");
  return name;
}
