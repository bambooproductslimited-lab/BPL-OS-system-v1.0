-- Property Management's own department, under BPL: whoever is in it is
-- Property Management's staff, and may be put only on Property Management's
-- work orders and routines (services/woStaff.js). HR moves the right people
-- into it on their profile. Made only if no department has that name yet.
INSERT INTO departments (code, name, company_id, status)
SELECT 'PMG', 'Property Management', (SELECT id FROM companies WHERE code = 'BPL'), 'active'
WHERE NOT EXISTS (SELECT 1 FROM departments WHERE lower(name) = 'property management' OR code = 'PMG')
  AND EXISTS (SELECT 1 FROM companies WHERE code = 'BPL');
