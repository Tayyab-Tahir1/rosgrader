import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/server";
import { taskIdParam } from "../../../../_lib/context";
import { publishHref } from "../../../review/publish-href";

/** S46: publishing moved to Review → Publish; old links and bookmarks land there, on the same task. */
export default async function PublishPage({ params, searchParams }: PageProps<"/admin/tasks/[task]/publish">) {
  await requireAdmin();
  const taskId = taskIdParam((await params).task);
  redirect(publishHref(taskId, { adjust: (await searchParams).adjust === "1" }));
}
