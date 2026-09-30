"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { secureCookies } from "@/lib/auth/cookie";
import { homeFor, requireUser } from "@/lib/auth/server";
import { COURSE_COOKIE, listCourses } from "./context";

/** Top-bar course switcher: remember the chosen course and go back to the role's home in that course. */
export async function switchCourseAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = Number(formData.get("courseId"));
  const course = listCourses().find((c) => c.id === id);
  if (course) {
    (await cookies()).set(COURSE_COOKIE, String(course.id), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: secureCookies(),
      maxAge: 60 * 60 * 24 * 365,
    });
  }
  redirect(user.role === "admin" ? homeFor(user) : "/queue");
}
