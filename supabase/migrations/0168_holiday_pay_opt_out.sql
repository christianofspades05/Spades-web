-- Lets the owner leave a staff member out of holiday pay (e.g. a part-timer
-- whose holiday pay comes from their main job). They earn normal pay on
-- holidays they work and nothing on ones they don't.
alter table payroll_employees
  add column holiday_pay boolean not null default true;
