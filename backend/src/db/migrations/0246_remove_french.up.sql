-- French is no longer one of the OS's languages (frontend lib/i18n.jsx):
-- whoever read it reads English, and a person's kiosk language is English
-- or Chinese.
UPDATE users SET locale = 'en' WHERE locale LIKE 'fr%';
UPDATE employees SET language = NULL WHERE language = 'fr';
ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_language_check;
ALTER TABLE employees ADD CONSTRAINT employees_language_check CHECK (language IN ('en', 'zh'));
