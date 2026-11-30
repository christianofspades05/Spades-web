-- Selfie verification on clock-out too (same private attendance-photos
-- bucket and signed-upload flow as clock-in, see 0141).
--
-- Null for owner-entered or owner-closed shifts and for shifts clocked out
-- before this feature.
alter table attendance_logs add column clock_out_photo_path text;
