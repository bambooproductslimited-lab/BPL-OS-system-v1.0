-- The receipt no longer prints by itself after payment (Till settings →
-- Receipt → "Print the receipt after payment" turns it back on): off for
-- every restaurant that had saved it on.
UPDATE restaurant_till_settings
SET settings = jsonb_set(settings, '{receipt,autoPrint}', 'false'::jsonb, true), updated_at = now()
WHERE settings ? 'receipt' AND jsonb_typeof(settings->'receipt') = 'object' AND settings->'receipt'->>'autoPrint' = 'true';
