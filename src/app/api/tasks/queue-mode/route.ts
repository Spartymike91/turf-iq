import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveCourseIdServer } from "@/lib/supabase/course-context.server";

// Sets whether employees see all their tasks or one at a time. A server route
// because assistants schedule tasks but may not edit employee records; this
// changes that one setting and nothing else.
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const context = await resolveCourseIdServer(supabase, user);
  if (!context) return NextResponse.json({ error: "No course found for this user." }, { status: 404 });

  const { employee_id, one_at_a_time } = (await request.json()) as { employee_id?: string; one_at_a_time?: boolean };
  if (typeof one_at_a_time !== "boolean") {
    return NextResponse.json({ error: "one_at_a_time is required." }, { status: 400 });
  }

  const adminClient = createAdminClient();
  const { data: membership } = await adminClient
    .from("course_members")
    .select("role")
    .eq("user_id", user.id)
    .eq("course_id", context.courseId)
    .maybeSingle();
  if (!membership || !["owner", "superintendent", "assistant"].includes(membership.role)) {
    return NextResponse.json({ error: "Only an owner, superintendent, or assistant can change this." }, { status: 403 });
  }

  // No employee_id means everyone on the course.
  let update = adminClient
    .from("employees")
    .update({ one_task_at_a_time: one_at_a_time })
    .eq("course_id", context.courseId);
  if (employee_id) update = update.eq("id", employee_id);
  const { error } = await update;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
