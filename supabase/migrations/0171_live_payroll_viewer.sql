-- Lets chosen staff see the TikTok LIVE Payroll and Pay calendar tabs without
-- can_manage_payroll, which would also open everyone's salaries in Attendance
-- & Payroll. View only: changing LIVE pay still needs can_manage_payroll.
-- Set by hand per staff row, like can_manage_payroll (0140).
alter table public.staff_users
  add column can_view_live_payroll boolean not null default false;
