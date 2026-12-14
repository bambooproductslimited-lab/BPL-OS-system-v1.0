-- The order message and its reminder also go as a text message
-- (restaurantWhatsAppOrders.service.js), from the restaurant's own sender
-- ID: what happened to the text, next to what happened on WhatsApp.
ALTER TABLE restaurant_wa_messages DROP CONSTRAINT IF EXISTS restaurant_wa_messages_channel_check;
ALTER TABLE restaurant_wa_messages ADD CONSTRAINT restaurant_wa_messages_channel_check CHECK (channel IN ('api', 'link', 'sms'));
ALTER TABLE restaurant_wa_messages ADD COLUMN sms_status text NULL CHECK (sms_status IN ('sent', 'failed'));
ALTER TABLE restaurant_wa_messages ADD COLUMN sms_error text NOT NULL DEFAULT '';
ALTER TABLE restaurant_wa_messages ADD COLUMN sms_at timestamptz NULL;
