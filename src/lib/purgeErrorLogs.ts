import { createAdminClient } from "@/lib/supabase/admin";

// The Privacy Policy keeps technical logs and error reports for no longer than
// 12 months.
export async function purgeOldErrorLogs(adminClient: ReturnType<typeof createAdminClient>) {
  const cutoff = new Date();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  const { error } = await adminClient.from("error_log").delete().lt("created_at", cutoff.toISOString());
  if (error) console.error("error log cleanup failed:", error.message);
}
