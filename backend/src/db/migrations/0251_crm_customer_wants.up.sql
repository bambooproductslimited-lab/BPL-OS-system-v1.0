-- What a customer wants, typed by the team (crmInterests.service.js
-- saveTyped): beside what the OS reads from their chats (crm_interests),
-- for what was said on the phone or in person. One per customer profile;
-- the chat reading never changes it.
CREATE TABLE crm_customer_wants (
  customer_id  uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  body         text NOT NULL DEFAULT '',
  by_employee  uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
