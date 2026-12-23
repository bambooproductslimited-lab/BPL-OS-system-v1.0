-- What each dish sold (Till settings → Menu's 30 days, the reports): the
-- sale lines found by their dish, not read through for every dish.
CREATE INDEX IF NOT EXISTS idx_restaurant_order_items_menu_item ON restaurant_order_items(menu_item_id);
