ALTER TABLE restaurant_wa_messages DROP COLUMN IF EXISTS sms_at;
ALTER TABLE restaurant_wa_messages DROP COLUMN IF EXISTS sms_error;
ALTER TABLE restaurant_wa_messages DROP COLUMN IF EXISTS sms_status;
UPDATE restaurant_wa_messages SET channel = 'api' WHERE channel = 'sms';
ALTER TABLE restaurant_wa_messages DROP CONSTRAINT IF EXISTS restaurant_wa_messages_channel_check;
ALTER TABLE restaurant_wa_messages ADD CONSTRAINT restaurant_wa_messages_channel_check CHECK (channel IN ('api', 'link'));
