-- The order on WhatsApp (restaurantWhatsAppOrders.service.js): the message
-- that sends a customer their order when it goes to the kitchen, and the
-- reminder some minutes later. Sent by WhatsApp Business when it is set up
-- and will take it; otherwise it waits on the till, written, for the
-- cashier to send with one tap (a wa.me link).
CREATE TABLE restaurant_wa_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  -- The order it is about: an open order (a tab, gone once paid) or a sale.
  tab_id        uuid NULL,
  order_id      uuid NULL,
  ticket_number text NOT NULL DEFAULT '',
  kind          text NOT NULL CHECK (kind IN ('order', 'reminder')),
  name          text NOT NULL DEFAULT '',
  phone         text NOT NULL,
  body          text NOT NULL,
  due_at        timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped')),
  channel       text NULL CHECK (channel IN ('api', 'link')),
  attempted_at  timestamptz NULL,
  error         text NOT NULL DEFAULT '',
  sent_at       timestamptz NULL,
  sent_by       uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_rwa_due ON restaurant_wa_messages(status, due_at) WHERE status = 'pending';
CREATE INDEX idx_rwa_company ON restaurant_wa_messages(company_id, created_at);
