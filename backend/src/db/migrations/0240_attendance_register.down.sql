DELETE FROM role_permissions WHERE permission_key = 'attendance.register';
DELETE FROM permissions WHERE key = 'attendance.register';
DROP TABLE IF EXISTS attendance_register_checks;
DROP TABLE IF EXISTS attendance_register_marks;
DROP TABLE IF EXISTS attendance_register_keepers;
DROP TABLE IF EXISTS attendance_register_members;
DROP TABLE IF EXISTS attendance_registers;
