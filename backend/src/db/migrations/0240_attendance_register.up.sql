-- A supervisor's attendance register (attendanceRegister.service.js): the
-- paper or spreadsheet register a supervisor keeps by hand (P, A, H…),
-- kept in the OS so it can be held up against the kiosk clock-ins, and
-- every day they disagree shown for someone to look into.

CREATE TABLE attendance_registers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  created_by  uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Who is on it, and who keeps it (enters the marks).
CREATE TABLE attendance_register_members (
  register_id  uuid NOT NULL REFERENCES attendance_registers(id) ON DELETE CASCADE,
  employee_id  uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (register_id, employee_id)
);
CREATE TABLE attendance_register_keepers (
  register_id  uuid NOT NULL REFERENCES attendance_registers(id) ON DELETE CASCADE,
  employee_id  uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  PRIMARY KEY (register_id, employee_id)
);
CREATE INDEX idx_att_register_keepers_emp ON attendance_register_keepers(employee_id);

-- One mark per person per day: P present, A absent, H holiday, L on
-- leave, O off (a rest day). Who wrote it and when, and whether it came
-- from the old spreadsheet.
CREATE TABLE attendance_register_marks (
  register_id  uuid NOT NULL REFERENCES attendance_registers(id) ON DELETE CASCADE,
  employee_id  uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  date         date NOT NULL,
  mark         text NOT NULL CHECK (mark IN ('P', 'A', 'H', 'L', 'O')),
  note         text NOT NULL DEFAULT '',
  source       text NOT NULL DEFAULT 'entry' CHECK (source IN ('entry', 'import')),
  entered_by   uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  entered_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (register_id, employee_id, date)
);
CREATE INDEX idx_att_register_marks_date ON attendance_register_marks(register_id, date);

-- A disagreement looked into: what was found (the register was right, the
-- kiosk was right, or something else) and a note. Keyed by the kind of
-- disagreement, so a new one on the same day is asked about afresh.
CREATE TABLE attendance_register_checks (
  register_id  uuid NOT NULL REFERENCES attendance_registers(id) ON DELETE CASCADE,
  employee_id  uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  date         date NOT NULL,
  kind         text NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('register_right', 'kiosk_right', 'other')),
  note         text NOT NULL DEFAULT '',
  checked_by   uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  checked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (register_id, employee_id, date, kind)
);

INSERT INTO permissions (key, "group", label) VALUES
  ('attendance.register', 'Attendance', 'Keep a supervisor''s attendance register (for the registers they are a keeper of)')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, 'attendance.register' FROM roles r
WHERE r.key IN ('administrator', 'general_manager', 'hr_manager', 'finance_hr_manager', 'department_manager', 'supervisor')
ON CONFLICT DO NOTHING;
