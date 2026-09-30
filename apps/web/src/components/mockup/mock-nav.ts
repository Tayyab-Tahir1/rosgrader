import { ADMIN_NAV, GRADER_NAV, type NavItem } from "@/components/shell/nav";

export type MockRole = "admin" | "grader";

const MOCK_ROUTES: Record<string, string> = {
  queue: "/mockup/queue",
  overview: "/mockup/overview",
  users: "/mockup/users",
};

export function mockRole(value: unknown, fallback: MockRole): MockRole {
  return value === "admin" || value === "grader" ? value : fallback;
}

export function withRole(href: string, role: MockRole): string {
  return `${href}${href.includes("?") ? "&" : "?"}as=${role}`;
}

/** Real nav definitions, re-pointed at mockup routes; screens outside the mockup render disabled. */
export function mockNav(role: MockRole): NavItem[] {
  const base = role === "admin" ? ADMIN_NAV : GRADER_NAV;
  return base.map((item) => {
    const route = MOCK_ROUTES[item.key];
    return { ...item, href: route ? withRole(route, role) : null };
  });
}
