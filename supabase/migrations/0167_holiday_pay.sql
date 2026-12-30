-- Holiday pay settings, chosen by the owner per holiday.
--
-- paid_hours: hours an hourly staff member is paid even if they don't work.
-- premium_percent: increase on what they earn for hours worked that day
-- (30 = +30%, 100 = double pay).
-- Both 0 (every existing row) = the old behaviour, no holiday pay.
alter table attendance_day_marks
  add column paid_hours numeric(4, 2) not null default 0
    check (paid_hours between 0 and 24),
  add column premium_percent numeric(6, 2) not null default 0
    check (premium_percent between 0 and 500);

alter table payroll_items
  add column holiday_pay_cents integer not null default 0;
