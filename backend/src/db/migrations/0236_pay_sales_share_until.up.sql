-- A share of sales between two days (salesShares.service.js): counted from
-- starts_on and until ends_on (both kept, either left open). A pay run
-- outside those days pays none of it.
ALTER TABLE pay_sales_shares ADD COLUMN ends_on date NULL;
ALTER TABLE pay_sales_shares ADD CONSTRAINT pay_sales_shares_dates CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on);
