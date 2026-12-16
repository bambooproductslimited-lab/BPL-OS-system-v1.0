ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_language_check;
ALTER TABLE employees ADD CONSTRAINT employees_language_check CHECK (language IN ('en', 'fr', 'zh'));
