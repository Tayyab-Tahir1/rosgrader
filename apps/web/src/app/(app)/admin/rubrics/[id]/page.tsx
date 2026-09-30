import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/server";

/** `/admin/rubrics/<id>` (the link S4 uses from a task page) opens the builder, keeping ?v=. */
export default async function RubricPage({ params, searchParams }: PageProps<"/admin/rubrics/[id]">) {
  await requireAdmin();
  const { id } = await params;
  const v = (await searchParams).v;
  redirect(`/admin/rubrics/${encodeURIComponent(id)}/edit${typeof v === "string" ? `?v=${encodeURIComponent(v)}` : ""}`);
}
