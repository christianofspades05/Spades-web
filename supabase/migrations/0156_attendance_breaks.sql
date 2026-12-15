-- Break button on My Time. While a staff member is on break,
-- break_started_at holds when it began; ending the break (or clocking out)
-- adds the elapsed minutes to break_minutes and clears it.
--
-- break_minutes keeps its meaning: null = the automatic unpaid break from
-- the pay profile (only on shifts over 5 hrs); a number = the actual break
-- taken (or the owner's override), which replaces the automatic one.
alter table attendance_logs add column break_started_at timestamptz;

alter table attendance_logs
  add constraint attendance_logs_break_within_shift
  check (break_started_at is null or break_started_at >= clock_in_at);
