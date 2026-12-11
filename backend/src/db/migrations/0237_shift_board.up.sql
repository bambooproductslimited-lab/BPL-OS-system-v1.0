-- The shift board (shiftBoard.service.js): a restaurant's shifts, each with
-- its day, times and pay, for its staff to work. Management sets the shift
-- types (a name, start and end, the pay for the shift, how many people,
-- which weekdays), and fills the first weeks itself; from then on the staff
-- pick their own on the staff page. A shift taken by one person is gone for
-- everyone else. What a shift pays is their pay for that day.

-- Per company: when the board starts, how many weeks management fills
-- (the staff pick from the week after), how many weeks ahead the board is
-- open, and until how many hours before a shift someone may give it back.
CREATE TABLE shift_boards (
  company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  starts_on date NOT NULL,
  managed_weeks integer NOT NULL DEFAULT 2 CHECK (managed_weeks BETWEEN 0 AND 12),
  weeks_ahead integer NOT NULL DEFAULT 4 CHECK (weeks_ahead BETWEEN 1 AND 12),
  give_back_hours integer NOT NULL DEFAULT 24 CHECK (give_back_hours BETWEEN 0 AND 168),
  updated_by uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The kinds of shift: "Morning, 07:00 to 15:00, GHS 80, 3 people, every day".
CREATE TABLE shift_board_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  starts time NOT NULL,
  ends time NOT NULL,
  pay numeric(10,2) NOT NULL CHECK (pay >= 0),
  places integer NOT NULL DEFAULT 1 CHECK (places BETWEEN 1 AND 50),
  weekdays smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
  role text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts <> ends)
);
CREATE INDEX idx_shift_board_shifts_company ON shift_board_shifts (company_id);

-- Each place on each day: one person at most. taken_by says who put them
-- there: 'manager' (assigned) or 'self' (picked on the staff page).
CREATE TABLE shift_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  shift_id uuid NULL REFERENCES shift_board_shifts(id) ON DELETE SET NULL,
  day date NOT NULL,
  place smallint NOT NULL DEFAULT 1,
  name text NOT NULL,
  starts time NOT NULL,
  ends time NOT NULL,
  pay numeric(10,2) NOT NULL CHECK (pay >= 0),
  role text NOT NULL DEFAULT '',
  employee_id uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  taken_by text NULL CHECK (taken_by IN ('manager', 'self')),
  taken_at timestamptz NULL,
  assigned_by uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shift_id, day, place)
);
CREATE INDEX idx_shift_slots_company_day ON shift_slots (company_id, day);
CREATE INDEX idx_shift_slots_employee_day ON shift_slots (employee_id, day) WHERE employee_id IS NOT NULL;

-- On the payslip: the shifts worked from the board and what they paid
-- (paid in place of the daily rate for those days).
ALTER TABLE payslips ADD COLUMN shift_pay numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE payslips ADD COLUMN shift_lines jsonb NULL;
