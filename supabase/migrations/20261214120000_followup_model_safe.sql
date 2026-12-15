-- Distinguish revisions generated from model-safe input from older AI drafts, which may
-- contain custom problem text (including text that has since been deleted).
alter table public.followup_draft_versions
  drop constraint followup_draft_versions_gate_status_check;
alter table public.followup_draft_versions
  add constraint followup_draft_versions_gate_status_check
  check (gate_status in ('passed', 'unchecked', 'model_safe'));
