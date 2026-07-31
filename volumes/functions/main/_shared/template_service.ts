export class TemplateService {
  constructor(private supabase: any) { }

  /**
   * Fetches the appropriate template from the database.
   * Prioritizes branch-specific templates over global (null branch_id) ones.
   */
  async getTemplate(
    eventType: string,
    recipientType: string,
    channel: string,
    language: string,
    branchId: string,
  ): Promise<string | null> {
    // We fetch both branch-specific and global templates for this criterion
    const { data, error } = await this.supabase
      .from("message_templates")
      .select("body, branch_id")
      .eq("event_type", eventType)
      .eq("recipient_type", recipientType)
      .eq("channel", channel)
      .eq("language", language)
      .eq("is_enabled", true)
      .or(`branch_id.eq.${branchId},branch_id.is.null`)
      .order("branch_id", { ascending: false }); // Non-null (branch specific) should come first usually, but Postgres sort order for nulls implies explicit handling or fetching logic.
    // Actually standard SQL: NULLS LAST is default for ASC, NULLS FIRST for DESC.
    // If we order by branch_id (UUID), it's arbitrary.
    // Better strategy: Fetch all matches and pick best in JS.

    if (error) {
      console.error("[TemplateService] Error fetching template:", error);
      return null;
    }

    if (!data || data.length === 0) return null;

    // Prioritize template with matching branch_id
    const branchTemplate = data.find((t: any) => t.branch_id === branchId);
    if (branchTemplate) return branchTemplate.body;

    // Fallback to global template (branch_id is null)
    const globalTemplate = data.find((t: any) => t.branch_id === null);
    return globalTemplate ? globalTemplate.body : null;
  }

  /**
   * Replaces placeholders in the template body with actual values.
   */
  render(templateBody: string, params: Record<string, string>): string {
    let result = templateBody;
    for (const [key, value] of Object.entries(params)) {
      // Replace {{key}} case-insensitively or strictly?
      // The user showed example {{client_name}} so strict match on {{key}} is good.
      result = result.replace(new RegExp(`{{${key}}}`, "g"), value || "");
    }
    return result;
  }
}
