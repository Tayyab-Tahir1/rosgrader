import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/server";
import { taskIdParam } from "../../../_lib/context";

export default async function TaskPage({ params }: PageProps<"/admin/tasks/[task]">) {
  await requireAdmin();
  redirect(`/admin/tasks/${taskIdParam((await params).task)}/submissions`);
}
