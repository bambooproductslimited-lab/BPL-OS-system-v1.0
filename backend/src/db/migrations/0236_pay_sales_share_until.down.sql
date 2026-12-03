ALTER TABLE pay_sales_shares DROP CONSTRAINT IF EXISTS pay_sales_shares_dates;
ALTER TABLE pay_sales_shares DROP COLUMN IF EXISTS ends_on;
