-- Other ways of paying on the till again, each with its name (restaurant
-- TillMoney planPayments): the ones the manager lists in the till settings
-- (Bank transfer, Hubtel, a voucher, a company account…) or one the cashier
-- types. "Other" was taken off because a sale paid that way said nothing of
-- how; now each such payment keeps what it was, and every report by way of
-- paying shows it by that name (ORDER_METHODS_SQL: 'other:' || label).
ALTER TABLE restaurant_order_payments ADD COLUMN label text NOT NULL DEFAULT '';
